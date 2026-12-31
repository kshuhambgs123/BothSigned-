-- Domains an organization controls, and the public registry of Agent Cards.
CREATE TABLE identity.domain (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid        NOT NULL REFERENCES identity.organization,
  domain          text        NOT NULL CHECK (domain ~ '^[a-z0-9.-]{3,253}$'),
  token           text        NOT NULL,
  verified_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- Not unique across organizations: that would reveal who else uses BothSigned.
  UNIQUE (organization_id, domain)
);

-- Agents can now make changes themselves.
ALTER TABLE identity.audit_event DROP CONSTRAINT audit_event_actor_type_check;
ALTER TABLE identity.audit_event ADD CONSTRAINT audit_event_actor_type_check
  CHECK (actor_type IN ('developer', 'operator', 'agent'));

CREATE SCHEMA registry;
REVOKE ALL ON SCHEMA registry FROM PUBLIC;
GRANT USAGE ON SCHEMA registry TO bothsigned_app;

-- Every published card is kept, so others can see what an agent claimed at some time.
CREATE TABLE registry.card_version (
  agent_id         uuid        NOT NULL,
  number           int         NOT NULL CHECK (number > 0),
  organization_id  uuid        NOT NULL,
  card             jsonb       NOT NULL,
  card_sha256      text        NOT NULL CHECK (card_sha256 ~ '^[0-9a-f]{64}$'),
  signed_by_key_id text,
  published_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, number),
  FOREIGN KEY (organization_id, agent_id) REFERENCES identity.agent (organization_id, id)
);

CREATE TABLE registry.listing (
  agent_id        uuid        PRIMARY KEY,
  organization_id uuid        NOT NULL,
  -- Never changes, so pages stay stable while cards are updated.
  position        uuid        NOT NULL UNIQUE DEFAULT uuidv7(),
  status          text        NOT NULL CHECK (status IN ('listed', 'withdrawn')),
  current_number  int         NOT NULL,
  search          tsvector    NOT NULL,
  tags            text[]      NOT NULL,
  bindings        text[]      NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, agent_id) REFERENCES identity.agent (organization_id, id),
  FOREIGN KEY (agent_id, current_number) REFERENCES registry.card_version (agent_id, number)
);
CREATE INDEX listing_organization ON registry.listing (organization_id, position);
CREATE INDEX listing_search ON registry.listing USING gin (search);
CREATE INDEX listing_tags ON registry.listing USING gin (tags);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['identity.domain', 'registry.card_version', 'registry.listing'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant ON %s TO bothsigned_app
         USING (organization_id = core.current_organization())
         WITH CHECK (organization_id = core.current_organization())', t);
  END LOOP;
  -- The API's own access stays limited to one organization. What is public is defined only by the
  -- views below, which run with the rights of their owner. The owner may therefore read these.
  FOREACH t IN ARRAY ARRAY['identity.organization', 'identity.agent', 'identity.domain',
                           'registry.card_version', 'registry.listing'] LOOP
    EXECUTE format(
      'CREATE POLICY directory ON %s FOR SELECT TO bothsigned_owner USING (true)', t);
  END LOOP;
END $$;

-- A proof of control expires, because domains are sold and lapse.
CREATE VIEW identity.verified_domain AS
  SELECT organization_id, domain FROM identity.domain
  WHERE verified_at > now() - interval '90 days';

-- Agents that may appear in public. Suspension takes effect at once.
CREATE VIEW identity.public_agent AS
  SELECT a.id AS agent_id, o.id AS organization_id, o.name AS organization_name,
         ARRAY(SELECT d.domain FROM identity.verified_domain d
               WHERE d.organization_id = o.id ORDER BY d.domain) AS verified_domains
  FROM identity.agent a JOIN identity.organization o ON o.id = a.organization_id
  WHERE a.status = 'active' AND o.status = 'active';

CREATE VIEW registry.public_listing AS
  SELECT l.agent_id, l.position, l.search, l.tags, l.bindings, l.current_number,
         p.organization_id, p.organization_name, p.verified_domains
  FROM registry.listing l JOIN identity.public_agent p ON p.agent_id = l.agent_id
  WHERE l.status = 'listed';

CREATE VIEW registry.public_card_version AS
  SELECT v.agent_id, v.number, v.card, v.card_sha256, v.signed_by_key_id, v.published_at
  FROM registry.card_version v JOIN registry.public_listing l ON l.agent_id = v.agent_id;

GRANT SELECT, INSERT, DELETE, UPDATE (verified_at) ON identity.domain TO bothsigned_app;
GRANT SELECT ON identity.verified_domain, identity.public_agent TO bothsigned_app;
-- Card versions can be added but never changed or deleted.
GRANT SELECT, INSERT ON registry.card_version TO bothsigned_app;
GRANT SELECT, INSERT, UPDATE (status, current_number, search, tags, bindings, updated_at)
  ON registry.listing TO bothsigned_app;
GRANT SELECT ON registry.public_listing, registry.public_card_version TO bothsigned_app;
