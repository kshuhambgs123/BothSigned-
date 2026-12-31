-- Remembers the public address, because it is part of every agent's ID.
CREATE TABLE identity.deployment (
  only_row   boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  public_url text    NOT NULL
);
GRANT SELECT, INSERT (public_url) ON identity.deployment TO bothsigned_app;
