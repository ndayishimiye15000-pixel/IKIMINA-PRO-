# IKIMINA-PRO-

## Storage

The server uses Firestore by default. Set `FIREBASE_PROJECT_ID` (or
`GOOGLE_CLOUD_PROJECT`) and provide Google Application Default Credentials,
for example through `GOOGLE_APPLICATION_CREDENTIALS` or the hosting platform's
service identity. Do not commit credentials.

On first Firestore startup, the server copies existing records from the current
SQL database into Firestore if Firestore has not been initialized. Source SQL
rows remain in place. Firestore collections are named after the SQL tables; the
importer copies groups, members, users, savings, loans, repayments, charges,
guarantees, pledges, deductions, penalty payments, share purchases, and share
changes.

The current SQL handlers run against an in-memory PGlite cache to preserve the
existing transaction and finance behavior. SQL transactions are committed to
Firestore transactions, and the cache is restored from Firestore at startup.
Run one server process per Firestore dataset; concurrent changes from another
process are rejected rather than overwriting newer Firestore data.

Set `STORAGE_BACKEND=sql` to run against the existing PGlite database under
`packages/app/data`, or the PostgreSQL database configured by `DATABASE_URL`.
This is an explicit backend choice, not automatic failover; SQL writes made
while running in Firestore mode are not mirrored back to SQL. Export the latest
Firestore data before switching back to SQL.
