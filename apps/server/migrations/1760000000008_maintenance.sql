-- Limit recurring cleanup scans to pending account work and collectible private objects.
-- Up Migration
CREATE INDEX account_deletions_due ON account_deletions(firebase_project,retry_after) WHERE NOT completed;
CREATE INDEX media_objects_private ON media_objects(namespace,key) WHERE NOT public AND NOT service_owned;
CREATE INDEX media_grants_owner ON media_grants(account_id);
