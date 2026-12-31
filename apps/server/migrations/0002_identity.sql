-- Organizations, developers, agents, their keys, and the server's own signing keys.
CREATE SCHEMA identity;
REVOKE ALL ON SCHEMA identity FROM PUBLIC;
GRANT USAGE ON SCHEMA identity TO bothsigned_app;

-- NULL when no organization is set, so policies then match nothing.
CREATE FUNCTION core.current_organization() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  RETURN nullif(current_setting('app.organization_id', true), '')::uuid;

CREATE TABLE identity.organization (
  id         uuid        PRIMARY KEY,
  name       text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  status     text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE identity.developer (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid        NOT NULL REFERENCES identity.organization,
  email           text        NOT NULL CHECK (email = lower(email) AND length(email) <= 254),
  name            text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  role            text        NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  disabled_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, email)
);

CREATE TABLE identity.api_key (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid        NOT NULL,
  developer_id    uuid        NOT NULL,
  name            text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  secret_hash     bytea       NOT NULL CHECK (length(secret_hash) = 32),
  expires_at      timestamptz,
  revoked_at      timestamptz,
  last_used_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, developer_id)
    REFERENCES identity.developer (organization_id, id)
);
CREATE INDEX api_key_developer ON identity.api_key (organization_id, developer_id);

CREATE TABLE identity.agent (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid        NOT NULL REFERENCES identity.organization,
  name            text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  status          text        NOT NULL DEFAULT 'active'
                              CHECK (status IN ('active', 'suspended', 'revoked')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);

CREATE TABLE identity.agent_key (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   uuid        NOT NULL,
  agent_id          uuid        NOT NULL,
  -- One key belongs to one agent, for ever, across all organizations.
  key_id            text        NOT NULL UNIQUE CHECK (key_id ~ '^[0-9a-f]{64}$'),
  public_jwk        jsonb       NOT NULL CHECK (NOT public_jwk ? 'd'),
  valid_from        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz,
  revoked_at        timestamptz,
  revocation_reason text        CHECK (length(revocation_reason) <= 500),
  FOREIGN KEY (organization_id, agent_id) REFERENCES identity.agent (organization_id, id)
);
CREATE INDEX agent_key_agent ON identity.agent_key (organization_id, agent_id);

CREATE TABLE identity.key_challenge (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid        NOT NULL,
  agent_id        uuid        NOT NULL,
  nonce_hash      bytea       NOT NULL UNIQUE,
  expires_at      timestamptz NOT NULL,
  FOREIGN KEY (organization_id, agent_id) REFERENCES identity.agent (organization_id, id)
);
CREATE INDEX key_challenge_agent ON identity.key_challenge (organization_id, agent_id);

CREATE TABLE identity.audit_event (
  -- Ordered by time, so pages neither skip nor repeat events written in the same moment.
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid        NOT NULL REFERENCES identity.organization,
  actor_type      text        NOT NULL CHECK (actor_type IN ('developer', 'operator')),
  actor_id        uuid,
  action          text        NOT NULL,
  target_id       text        NOT NULL,
  details         jsonb       NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_event_order ON identity.audit_event (organization_id, id DESC);

-- Belongs to the deployment, not to a tenant. Private keys are encrypted by the application.
CREATE TABLE identity.server_key (
  kid                   text        PRIMARY KEY,
  public_jwk            jsonb       NOT NULL CHECK (NOT public_jwk ? 'd'),
  encrypted_private_key bytea       NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  retire_at             timestamptz
);

-- Revocation is permanent, even if application code tries to undo it.
CREATE FUNCTION identity.keep_revocation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'agent' THEN
    IF OLD.status = 'revoked' AND NEW.status <> 'revoked' THEN
      RAISE EXCEPTION 'a revoked agent cannot be restored';
    END IF;
  ELSIF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'a revocation cannot be changed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER keep_revocation BEFORE UPDATE ON identity.agent
  FOR EACH ROW EXECUTE FUNCTION identity.keep_revocation();
CREATE TRIGGER keep_revocation BEFORE UPDATE ON identity.agent_key
  FOR EACH ROW EXECUTE FUNCTION identity.keep_revocation();
CREATE TRIGGER keep_revocation BEFORE UPDATE ON identity.api_key
  FOR EACH ROW EXECUTE FUNCTION identity.keep_revocation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['developer', 'api_key', 'agent', 'agent_key', 'key_challenge',
                           'audit_event', 'organization'] LOOP
    EXECUTE format('ALTER TABLE identity.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE identity.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant ON identity.%I TO bothsigned_app
         USING (%2$I = core.current_organization())
         WITH CHECK (%2$I = core.current_organization())',
      t, CASE t WHEN 'organization' THEN 'id' ELSE 'organization_id' END);
  END LOOP;
END $$;

-- Only what the API needs. Nothing can be deleted except used challenges.
GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA identity TO bothsigned_app;
GRANT UPDATE (status) ON identity.organization, identity.agent TO bothsigned_app;
GRANT UPDATE (disabled_at) ON identity.developer TO bothsigned_app;
GRANT UPDATE (revoked_at, last_used_at) ON identity.api_key TO bothsigned_app;
GRANT UPDATE (expires_at, revoked_at, revocation_reason) ON identity.agent_key TO bothsigned_app;
GRANT UPDATE (retire_at) ON identity.server_key TO bothsigned_app;
GRANT DELETE ON identity.key_challenge TO bothsigned_app;
