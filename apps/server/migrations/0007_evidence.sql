-- Signed records of tasks. Statements are only ever added. Contents can be deleted.
CREATE SCHEMA evidence;
REVOKE ALL ON SCHEMA evidence FROM PUBLIC;
GRANT USAGE ON SCHEMA evidence TO bothsigned_app, bothsigned_worker;

-- Public keys of this server as a witness. Only the worker has the private keys.
CREATE TABLE evidence.witness_key (
  key_id     text        PRIMARY KEY CHECK (key_id ~ '^[0-9a-f]{64}$'),
  public_jwk jsonb       NOT NULL,
  -- New agreements must name this one.
  current    boolean     NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX witness_key_current ON evidence.witness_key (current) WHERE current;

-- Keys with which people sign verdicts.
CREATE TABLE evidence.reviewer_key (
  key_id          text        PRIMARY KEY CHECK (key_id ~ '^[0-9a-f]{64}$'),
  organization_id uuid        NOT NULL,
  developer_id    uuid        NOT NULL,
  public_jwk      jsonb       NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  revoked_at      timestamptz,
  FOREIGN KEY (organization_id, developer_id)
    REFERENCES identity.developer (organization_id, id)
);
CREATE INDEX reviewer_key_developer ON evidence.reviewer_key (developer_id);

-- The columns about organizations and agents never change. The others repeat what the statements
-- say, so that records can be searched.
CREATE TABLE evidence.record (
  id                        uuid           PRIMARY KEY,
  -- Our own order, because the requester chooses the ID.
  position                  bigint         GENERATED ALWAYS AS IDENTITY UNIQUE,
  requester_organization_id uuid           NOT NULL,
  requester_agent_id        uuid           NOT NULL,
  provider_organization_id  uuid           NOT NULL,
  provider_agent_id         uuid           NOT NULL,
  verifier_organization_ids uuid[]         NOT NULL,
  witness_key_id            text           NOT NULL REFERENCES evidence.witness_key,
  deadline_at               timestamptz(3) NOT NULL,
  head                      text           NOT NULL,
  statements                int            NOT NULL DEFAULT 1,
  -- Bytes of data that were uploaded, including deleted ones.
  bytes                     int            NOT NULL DEFAULT 0,
  agreed_at                 timestamptz(3),
  -- The latest delivery.
  delivery                  text,
  decision                  text           CHECK (decision IN ('accepted', 'rejected')),
  deadline_missed           boolean        NOT NULL DEFAULT false,
  -- When the worker should run the built-in checks. Null if there is nothing to check.
  check_at                  timestamptz(3),
  check_attempts            int            NOT NULL DEFAULT 0,
  created_at                timestamptz(3) NOT NULL DEFAULT now(),
  updated_at                timestamptz(3) NOT NULL DEFAULT now(),
  FOREIGN KEY (requester_organization_id, requester_agent_id)
    REFERENCES identity.agent (organization_id, id),
  FOREIGN KEY (provider_organization_id, provider_agent_id)
    REFERENCES identity.agent (organization_id, id),
  CHECK (delivery IS NULL OR agreed_at IS NOT NULL),
  CHECK (decision IS NULL OR delivery IS NOT NULL)
);
CREATE INDEX record_requester ON evidence.record (requester_organization_id, position DESC);
CREATE INDEX record_provider ON evidence.record (provider_organization_id, position DESC);
CREATE INDEX record_verifier ON evidence.record USING gin (verifier_organization_ids);
CREATE INDEX record_proposed ON evidence.record (provider_agent_id) WHERE agreed_at IS NULL;
CREATE INDEX record_deadline ON evidence.record (deadline_at)
  WHERE agreed_at IS NOT NULL AND delivery IS NULL AND NOT deadline_missed;
CREATE INDEX record_check ON evidence.record (check_at) WHERE check_at IS NOT NULL;
CREATE INDEX record_idle ON evidence.record (updated_at);

-- Who may sign verdicts: an agent, a person, or this server (neither).
CREATE TABLE evidence.verifier (
  record_id       uuid NOT NULL REFERENCES evidence.record,
  key_id          text NOT NULL,
  organization_id uuid,
  agent_id        uuid,
  developer_id    uuid,
  -- The delivery for which this verifier has given a result for all of its criteria.
  done_for        text,
  PRIMARY KEY (record_id, key_id),
  CHECK (num_nonnulls(agent_id, developer_id) = num_nonnulls(organization_id))
);
CREATE INDEX verifier_agent ON evidence.verifier (agent_id, record_id) WHERE agent_id IS NOT NULL;
CREATE INDEX verifier_developer ON evidence.verifier (developer_id, record_id)
  WHERE developer_id IS NOT NULL;

CREATE TABLE evidence.statement (
  record_id   uuid           NOT NULL REFERENCES evidence.record,
  sequence    int            NOT NULL CHECK (sequence >= 0),
  digest      text           NOT NULL UNIQUE CHECK (digest ~ '^[0-9a-f]{64}$'),
  kind        text           NOT NULL CHECK (kind IN
    ('agreement', 'event', 'delivery', 'verdict', 'outcome', 'observation')),
  -- The exact bytes that were signed.
  payload     bytea          NOT NULL,
  received_at timestamptz(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, sequence)
);
CREATE TABLE evidence.signature (
  -- The order in which signatures enter the log.
  position    bigint         GENERATED ALWAYS AS IDENTITY UNIQUE,
  record_id   uuid           NOT NULL,
  sequence    int            NOT NULL,
  key_id      text           NOT NULL CHECK (key_id ~ '^[0-9a-f]{64}$'),
  public_jwk  jsonb          NOT NULL,
  value       bytea          NOT NULL,
  received_at timestamptz(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, sequence, key_id),
  FOREIGN KEY (record_id, sequence) REFERENCES evidence.statement
);

-- What the commitments in the statements stand for. Deleting empties every describing column.
CREATE TABLE evidence.content (
  record_id       uuid           NOT NULL REFERENCES evidence.record,
  commitment      text           NOT NULL CHECK (commitment ~ '^[0-9a-f]{64}$'),
  -- Who added it, and so may delete it.
  organization_id uuid           NOT NULL,
  -- The name, type, size, hash, salt and location.
  opening         jsonb,
  data            bytea          CHECK (length(data) <= 1048576),
  created_at      timestamptz(3) NOT NULL DEFAULT now(),
  deleted_at      timestamptz(3),
  -- When the observation about the deletion was signed.
  recorded_at     timestamptz(3),
  PRIMARY KEY (record_id, commitment),
  CHECK (CASE WHEN deleted_at IS NULL THEN opening IS NOT NULL
    ELSE num_nonnulls(opening, data) = 0 END),
  CHECK (recorded_at IS NULL OR deleted_at IS NOT NULL)
);
CREATE INDEX content_unrecorded ON evidence.content (deleted_at)
  WHERE deleted_at IS NOT NULL AND recorded_at IS NULL;

-- While an organization holds a record, nobody can delete its contents.
CREATE TABLE evidence.hold (
  record_id       uuid        NOT NULL REFERENCES evidence.record,
  organization_id uuid        NOT NULL REFERENCES identity.organization,
  until           timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, organization_id)
);

-- The log of this deployment: a Merkle tree over every accepted signature (RFC 9162).
CREATE TABLE evidence.log_entry (
  index     bigint PRIMARY KEY CHECK (index >= 0),
  record_id uuid   NOT NULL,
  sequence  int    NOT NULL,
  key_id    text   NOT NULL,
  UNIQUE (record_id, sequence, key_id),
  FOREIGN KEY (record_id, sequence, key_id) REFERENCES evidence.signature
);
-- Hashes of complete subtrees: 2^level entries, starting at index * 2^level.
CREATE TABLE evidence.log_node (
  level int    NOT NULL,
  index bigint NOT NULL,
  hash  bytea  NOT NULL CHECK (length(hash) = 32),
  PRIMARY KEY (level, index)
);
-- Signatures that are not in the log yet. Filled by a trigger, so none can be forgotten.
CREATE TABLE evidence.unlogged (
  position  bigint PRIMARY KEY,
  record_id uuid   NOT NULL,
  sequence  int    NOT NULL,
  key_id    text   NOT NULL
);
CREATE TABLE evidence.checkpoint (
  size       bigint         PRIMARY KEY CHECK (size > 0),
  envelope   jsonb          NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now()
);

CREATE FUNCTION evidence.queue_for_log() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO evidence.unlogged (position, record_id, sequence, key_id)
    VALUES (NEW.position, NEW.record_id, NEW.sequence, NEW.key_id);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION evidence.queue_for_log() FROM PUBLIC;
CREATE TRIGGER queue_for_log AFTER INSERT ON evidence.signature
  FOR EACH ROW EXECUTE FUNCTION evidence.queue_for_log();

-- The last line of defense: not even the owner of the tables changes history by mistake.
CREATE FUNCTION evidence.refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'evidence is never changed or deleted';
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['statement', 'signature', 'log_entry', 'log_node', 'checkpoint'] LOOP
    EXECUTE format('CREATE TRIGGER append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON evidence.%I
      FOR EACH STATEMENT EXECUTE FUNCTION evidence.refuse_change()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['reviewer_key', 'record', 'verifier', 'statement', 'signature',
    'content', 'hold', 'log_entry', 'unlogged'] LOOP
    EXECUTE format('ALTER TABLE evidence.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE evidence.%I FORCE ROW LEVEL SECURITY', t);
    -- The worker acts on records of every organization.
    EXECUTE format(
      'CREATE POLICY witness ON evidence.%I TO bothsigned_worker USING (true) WITH CHECK (true)', t);
  END LOOP;
  -- Whoever can see the record can see everything in it.
  FOREACH t IN ARRAY ARRAY['verifier', 'statement', 'signature', 'log_entry'] LOOP
    EXECUTE format(
      'CREATE POLICY parties ON evidence.%I TO bothsigned_app
         USING (EXISTS (SELECT FROM evidence.record r WHERE r.id = record_id))
         WITH CHECK (EXISTS (SELECT FROM evidence.record r WHERE r.id = record_id))', t);
  END LOOP;
END $$;

CREATE POLICY read ON evidence.record FOR SELECT TO bothsigned_app
  USING (core.current_organization() IN (requester_organization_id, provider_organization_id)
    OR core.current_organization() = ANY (verifier_organization_ids));
CREATE POLICY change ON evidence.record FOR UPDATE TO bothsigned_app
  USING (core.current_organization() IN (requester_organization_id, provider_organization_id)
    OR core.current_organization() = ANY (verifier_organization_ids));
CREATE POLICY propose ON evidence.record FOR INSERT TO bothsigned_app
  WITH CHECK (requester_organization_id = core.current_organization());
CREATE POLICY read ON evidence.content FOR SELECT TO bothsigned_app
  USING (EXISTS (SELECT FROM evidence.record r WHERE r.id = record_id));
CREATE POLICY add ON evidence.content FOR INSERT TO bothsigned_app
  WITH CHECK (organization_id = core.current_organization()
    AND EXISTS (SELECT FROM evidence.record r WHERE r.id = record_id));
CREATE POLICY change ON evidence.content FOR UPDATE TO bothsigned_app
  USING (organization_id = core.current_organization());
CREATE POLICY tenant ON evidence.reviewer_key TO bothsigned_app
  USING (organization_id = core.current_organization())
  WITH CHECK (organization_id = core.current_organization());
-- Everyone who can see the record can see that it is held, but each only changes its own hold.
CREATE POLICY read ON evidence.hold FOR SELECT TO bothsigned_app
  USING (EXISTS (SELECT FROM evidence.record r WHERE r.id = record_id));
CREATE POLICY own ON evidence.hold TO bothsigned_app
  USING (organization_id = core.current_organization())
  WITH CHECK (organization_id = core.current_organization()
    AND EXISTS (SELECT FROM evidence.record r WHERE r.id = record_id));

-- A reviewer may belong to another organization than the requester, who names the key. Shows only
-- keys in use, and only of people who can still sign in.
CREATE VIEW evidence.public_reviewer WITH (security_barrier) AS
  SELECT k.key_id, k.public_jwk, k.organization_id, k.developer_id
  FROM evidence.reviewer_key k
  JOIN identity.developer d ON d.id = k.developer_id
  JOIN identity.organization o ON o.id = k.organization_id
  WHERE k.revoked_at IS NULL AND d.disabled_at IS NULL AND o.status = 'active';
CREATE POLICY directory ON evidence.reviewer_key FOR SELECT TO bothsigned_owner USING (true);
CREATE POLICY directory ON identity.developer FOR SELECT TO bothsigned_owner USING (true);
CREATE POLICY queue ON evidence.unlogged FOR INSERT TO bothsigned_owner WITH CHECK (true);

GRANT SELECT ON evidence.witness_key, evidence.log_node, evidence.checkpoint,
  evidence.public_reviewer TO bothsigned_app;
GRANT SELECT, INSERT, UPDATE (revoked_at) ON evidence.reviewer_key TO bothsigned_app;
GRANT SELECT, INSERT, UPDATE (head, statements, bytes, agreed_at, delivery, decision, check_at,
  check_attempts, updated_at) ON evidence.record TO bothsigned_app;
GRANT SELECT, INSERT, UPDATE (done_for) ON evidence.verifier TO bothsigned_app;
GRANT SELECT, INSERT ON evidence.statement, evidence.signature TO bothsigned_app;
GRANT SELECT, INSERT, UPDATE (opening, data, deleted_at) ON evidence.content TO bothsigned_app;
GRANT SELECT, INSERT, UPDATE (until), DELETE ON evidence.hold TO bothsigned_app;
GRANT SELECT ON evidence.log_entry TO bothsigned_app;

GRANT SELECT, INSERT, UPDATE (current) ON evidence.witness_key TO bothsigned_worker;
GRANT SELECT, UPDATE (head, statements, deadline_missed, check_at, check_attempts, updated_at)
  ON evidence.record TO bothsigned_worker;
GRANT SELECT, UPDATE (done_for) ON evidence.verifier TO bothsigned_worker;
GRANT SELECT, INSERT ON evidence.statement, evidence.signature, evidence.log_entry,
  evidence.log_node, evidence.checkpoint TO bothsigned_worker;
GRANT SELECT, INSERT, UPDATE (opening, data, deleted_at, recorded_at)
  ON evidence.content TO bothsigned_worker;
GRANT SELECT ON evidence.hold TO bothsigned_worker;
GRANT SELECT, DELETE ON evidence.unlogged TO bothsigned_worker;
-- The worker needs the address of this server, which is part of what it signs.
GRANT USAGE ON SCHEMA identity TO bothsigned_worker;
GRANT SELECT ON identity.deployment TO bothsigned_worker;

-- A task can refer to an agreed record, and a record to one task only.
ALTER TABLE execution.task ADD COLUMN record_id uuid UNIQUE REFERENCES evidence.record;
