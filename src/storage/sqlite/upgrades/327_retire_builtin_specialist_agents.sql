-- Retire specialists by removing them from the starter catalog for new installs.
-- Older seeds and user-created agents share IDs and source_kind. Even a starter
-- may have edited profile files outside SQLite. Preserve installed agents,
-- provisioning jobs and routing, including the original session identities.
SELECT 1;
