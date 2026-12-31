-- What agents may do: grants, organization policies and a record of every decision.
CREATE SCHEMA access;
REVOKE ALL ON SCHEMA access FROM PUBLIC;
GRANT USAGE ON SCHEMA access TO bothsigned_app;

-- `organization_id` is always the organization whose resources these are, also for grants that
-- another organization's agent passed on.
CREATE TABLE access.permission_grant (
  id                     uuid        PRIMARY KEY,
  organization_id        uuid        NOT NULL REFERENCES identity.organization,
  parent_id              uuid,
  -- Every grant from the first one down to this one.
  path                   uuid[]      NOT NULL,
  holder_organization_id uuid        NOT NULL,
  holder_agent_id        uuid        NOT NULL,
  actions                text[]      NOT NULL CHECK (cardinality(actions) BETWEEN 1 AND 50),
  resources              text[]      NOT NULL CHECK (cardinality(resources) BETWEEN 1 AND 50),
  limits                 jsonb       NOT NULL CHECK (jsonb_typeof(limits) = 'object'),
  delegations_left       int         NOT NULL CHECK (delegations_left BETWEEN 0 AND 5),
  expires_at             timestamptz NOT NULL,
  issued_by_type         text        NOT NULL CHECK (issued_by_type IN ('developer', 'agent')),
  issued_by_id           uuid        NOT NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  revoked_at             timestamptz,
  revocation_reason      text        CHECK (length(revocation_reason) <= 500),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, parent_id) REFERENCES access.permission_grant (organization_id, id),
  FOREIGN KEY (holder_organization_id, holder_agent_id)
    REFERENCES identity.agent (organization_id, id),
  CHECK (cardinality(path) BETWEEN 1 AND 6 AND path[cardinality(path)] = id),
  CHECK (parent_id IS NOT DISTINCT FROM path[cardinality(path) - 1])
);
CREATE INDEX permission_grant_holder ON access.permission_grant (holder_agent_id, organization_id)
  WHERE revoked_at IS NULL;
CREATE INDEX permission_grant_organization ON access.permission_grant (organization_id, id);
CREATE INDEX permission_grant_path ON access.permission_grant USING gin (path);

CREATE TRIGGER keep_revocation BEFORE UPDATE ON access.permission_grant
  FOR EACH ROW EXECUTE FUNCTION identity.keep_revocation();

-- Every version is kept, because decisions refer to the version they used.
CREATE TABLE access.policy_version (
  organization_id uuid        NOT NULL REFERENCES identity.organization,
  number          int         NOT NULL CHECK (number > 0),
  policy          text        NOT NULL CHECK (length(policy) <= 16384),
  created_by      uuid        NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, number)
);

CREATE TABLE access.decision (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid        NOT NULL REFERENCES identity.organization,
  asked_by        uuid        NOT NULL,
  subject         text        NOT NULL,
  action          text        NOT NULL,
  resource        text        NOT NULL,
  input           jsonb       NOT NULL,
  allowed         boolean     NOT NULL,
  reason          text        NOT NULL,
  grant_path      uuid[],
  policy_number   int,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX decision_order ON access.decision (organization_id, id DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['permission_grant', 'policy_version', 'decision'] LOOP
    EXECUTE format('ALTER TABLE access.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE access.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant ON access.%I TO bothsigned_app
         USING (organization_id = core.current_organization())
         WITH CHECK (organization_id = core.current_organization())', t);
  END LOOP;
END $$;
-- An organization may also read the grants that its own agents hold from others.
CREATE POLICY holder ON access.permission_grant FOR SELECT TO bothsigned_app
  USING (holder_organization_id = core.current_organization());

-- The terms of a grant can never change, only its end. Policies and decisions are append-only.
GRANT SELECT, INSERT, UPDATE (revoked_at, revocation_reason) ON access.permission_grant
  TO bothsigned_app;
GRANT SELECT, INSERT ON access.policy_version, access.decision TO bothsigned_app;
