-- Tasks between agents. Every task belongs to exactly two organizations.
CREATE SCHEMA execution;
REVOKE ALL ON SCHEMA execution FROM PUBLIC;
GRANT USAGE ON SCHEMA execution TO bothsigned_app, bothsigned_worker;

-- An agent receives tasks only if its organization opened an inbox for it.
CREATE TABLE execution.inbox (
  agent_id        uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL,
  accepting       boolean     NOT NULL,
  max_attempts    int         NOT NULL CHECK (max_attempts BETWEEN 1 AND 10),
  attempt_seconds int         NOT NULL CHECK (attempt_seconds BETWEEN 10 AND 3600),
  task_seconds    int         NOT NULL CHECK (task_seconds BETWEEN 10 AND 2592000),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, agent_id) REFERENCES identity.agent (organization_id, id)
);

-- Times have millisecond precision, the same as in JavaScript, so they can be used for paging.
CREATE TABLE execution.task (
  id                        uuid           PRIMARY KEY,
  requester_organization_id uuid           NOT NULL,
  requester_agent_id        uuid           NOT NULL,
  provider_organization_id  uuid           NOT NULL,
  provider_agent_id         uuid           NOT NULL,
  context_id                text           NOT NULL CHECK (length(context_id) BETWEEN 1 AND 200),
  state                     text           NOT NULL DEFAULT 'submitted' CHECK (state IN
    ('submitted', 'working', 'input_required', 'auth_required',
     'completed', 'failed', 'canceled', 'rejected')),
  -- Why BothSigned ended the task. Null if an agent or a person did.
  failure                   text           CHECK (failure IN ('attempts', 'deadline')),
  attempt                   int            NOT NULL DEFAULT 0,
  max_attempts              int            NOT NULL,
  attempt_seconds           int            NOT NULL,
  available_at              timestamptz(3) NOT NULL DEFAULT now(),
  lease                     uuid,
  lease_expires_at          timestamptz(3),
  deadline_at               timestamptz(3) NOT NULL,
  last_sequence             int            NOT NULL DEFAULT 0,
  -- Size of everything in the history.
  bytes                     int            NOT NULL DEFAULT 0,
  created_at                timestamptz(3) NOT NULL DEFAULT now(),
  state_changed_at          timestamptz(3) NOT NULL DEFAULT now(),
  FOREIGN KEY (requester_organization_id, requester_agent_id)
    REFERENCES identity.agent (organization_id, id),
  FOREIGN KEY (provider_organization_id, provider_agent_id)
    REFERENCES identity.agent (organization_id, id),
  CHECK ((state = 'working') = (lease IS NOT NULL)),
  CHECK ((lease IS NULL) = (lease_expires_at IS NULL)),
  CHECK (failure IS NULL OR state = 'failed')
);
CREATE INDEX task_waiting ON execution.task (provider_agent_id, available_at, id)
  WHERE state = 'submitted';
CREATE INDEX task_open ON execution.task (provider_agent_id)
  WHERE state IN ('submitted', 'working', 'input_required', 'auth_required');
CREATE INDEX task_deadline ON execution.task (deadline_at)
  WHERE state IN ('submitted', 'working', 'input_required', 'auth_required');
CREATE INDEX task_lease ON execution.task (lease_expires_at) WHERE lease IS NOT NULL;
CREATE INDEX task_list ON execution.task
  (requester_agent_id, provider_agent_id, state_changed_at DESC, id DESC);
CREATE INDEX task_requester ON execution.task (requester_organization_id, id DESC);
CREATE INDEX task_provider ON execution.task (provider_organization_id, id DESC);

-- The history of a task. Rows are only ever added.
CREATE TABLE execution.task_event (
  task_id            uuid           NOT NULL REFERENCES execution.task,
  sequence           int            NOT NULL CHECK (sequence > 0),
  type               text           NOT NULL CHECK (type IN ('message', 'status', 'artifact')),
  data               jsonb          NOT NULL,
  attempt            int            NOT NULL,
  -- Null for events made by BothSigned itself or by a developer.
  sender_agent_id    uuid,
  recipient_agent_id uuid,
  -- The sender's own ID for this event, so that sending it again has no effect.
  key                text           CHECK (length(key) BETWEEN 1 AND 200),
  digest             text,
  created_at         timestamptz(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, sequence),
  UNIQUE (sender_agent_id, recipient_agent_id, key),
  CHECK (num_nulls(sender_agent_id, recipient_agent_id, key, digest) IN (0, 4))
);

-- Belongs to the requester alone. `sent_sequence` is the last event that was delivered.
CREATE TABLE execution.webhook (
  id              uuid           PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid           NOT NULL REFERENCES identity.organization,
  task_id         uuid           NOT NULL REFERENCES execution.task,
  config_id       text           NOT NULL CHECK (length(config_id) BETWEEN 1 AND 200),
  url             text           NOT NULL CHECK (length(url) <= 2000),
  secrets         bytea          NOT NULL,
  sent_sequence   int            NOT NULL,
  attempts        int            NOT NULL DEFAULT 0,
  -- Null while there is nothing to send.
  next_attempt_at timestamptz(3),
  stopped_at      timestamptz(3),
  last_error      text           CHECK (length(last_error) <= 200),
  created_at      timestamptz(3) NOT NULL DEFAULT now(),
  UNIQUE (task_id, config_id)
);
CREATE INDEX webhook_due ON execution.webhook (next_attempt_at)
  WHERE next_attempt_at IS NOT NULL AND stopped_at IS NULL;
CREATE INDEX webhook_organization ON execution.webhook (organization_id, id DESC);

-- The last line of defense against a bug that would reopen or rewrite a finished task.
CREATE FUNCTION execution.keep_outcome() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state IN ('completed', 'failed', 'canceled', 'rejected') THEN
    RAISE EXCEPTION 'a finished task cannot be changed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER keep_outcome BEFORE UPDATE ON execution.task
  FOR EACH ROW EXECUTE FUNCTION execution.keep_outcome();

-- Wakes everyone who waits for the task. Runs as the owner because the webhooks belong to the
-- requester, while the change may come from the provider.
CREATE FUNCTION execution.announce() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM pg_notify('execution_task', NEW.id || ' ' || NEW.provider_agent_id);
  UPDATE execution.webhook SET next_attempt_at = coalesce(next_attempt_at, now())
    WHERE task_id = NEW.id AND stopped_at IS NULL;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION execution.announce() FROM PUBLIC;
CREATE TRIGGER announce AFTER INSERT OR UPDATE OF last_sequence ON execution.task
  FOR EACH ROW EXECUTE FUNCTION execution.announce();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['inbox', 'task', 'task_event', 'webhook'] LOOP
    EXECUTE format('ALTER TABLE execution.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE execution.%I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['inbox', 'webhook'] LOOP
    EXECUTE format(
      'CREATE POLICY tenant ON execution.%I TO bothsigned_app
         USING (organization_id = core.current_organization())
         WITH CHECK (organization_id = core.current_organization())', t);
  END LOOP;
  -- The worker acts on tasks of every organization.
  FOREACH t IN ARRAY ARRAY['task', 'task_event', 'webhook'] LOOP
    EXECUTE format(
      'CREATE POLICY clock ON execution.%I TO bothsigned_worker USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
CREATE POLICY announce ON execution.webhook TO bothsigned_owner USING (true) WITH CHECK (true);

-- Both organizations can see and continue a task. Only the requester's can create one.
CREATE POLICY read ON execution.task FOR SELECT TO bothsigned_app
  USING (core.current_organization() IN (requester_organization_id, provider_organization_id));
CREATE POLICY change ON execution.task FOR UPDATE TO bothsigned_app
  USING (core.current_organization() IN (requester_organization_id, provider_organization_id));
CREATE POLICY request ON execution.task FOR INSERT TO bothsigned_app
  WITH CHECK (requester_organization_id = core.current_organization());
-- Whoever can see the task can see its history.
CREATE POLICY parties ON execution.task_event TO bothsigned_app
  USING (EXISTS (SELECT FROM execution.task t WHERE t.id = task_id))
  WITH CHECK (EXISTS (SELECT FROM execution.task t WHERE t.id = task_id));

GRANT SELECT, INSERT, UPDATE ON execution.inbox TO bothsigned_app;
GRANT SELECT, INSERT, UPDATE (state, failure, attempt, available_at, lease, lease_expires_at,
  last_sequence, bytes, state_changed_at) ON execution.task TO bothsigned_app;
GRANT SELECT, UPDATE (state, failure, attempt, available_at, lease, lease_expires_at,
  last_sequence, bytes, state_changed_at) ON execution.task TO bothsigned_worker;
GRANT SELECT, INSERT ON execution.task_event TO bothsigned_app, bothsigned_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON execution.webhook TO bothsigned_app;
GRANT SELECT, UPDATE (sent_sequence, attempts, next_attempt_at, stopped_at, last_error)
  ON execution.webhook TO bothsigned_worker;
