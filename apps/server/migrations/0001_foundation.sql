-- Foundation: transactional outbox and idempotent event processing.
CREATE SCHEMA core;
REVOKE ALL ON SCHEMA core FROM PUBLIC;
GRANT USAGE ON SCHEMA core TO bothsigned_app, bothsigned_worker;

CREATE TABLE core.outbox_event (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid        NOT NULL,
  type            text        NOT NULL CHECK (length(type) BETWEEN 1 AND 200),
  payload         jsonb       NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz
);
CREATE INDEX outbox_event_unpublished ON core.outbox_event (created_at, id)
  WHERE published_at IS NULL;

ALTER TABLE core.outbox_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.outbox_event FORCE ROW LEVEL SECURITY;

-- With no organization set, the comparison is NULL and no row matches.
CREATE POLICY tenant ON core.outbox_event TO bothsigned_app
  USING (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  WITH CHECK (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
-- The worker publishes events for every organization.
CREATE POLICY relay ON core.outbox_event TO bothsigned_worker USING (true) WITH CHECK (true);

GRANT SELECT, INSERT ON core.outbox_event TO bothsigned_app;
GRANT SELECT, UPDATE (published_at) ON core.outbox_event TO bothsigned_worker;

CREATE TABLE core.processed_event (
  event_id     uuid        NOT NULL,
  handler      text        NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, handler)
);
GRANT SELECT, INSERT ON core.processed_event TO bothsigned_worker;
