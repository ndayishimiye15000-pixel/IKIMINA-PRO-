# IKIMINA-PRO-

## Groups and administration

Groups can register from the sign-in page. New groups start with the default
interest rate and configure their share value and saving cycle from Settings.
Managers set the cycle start and end dates together; its length counts calendar
months inclusively. Existing groups retain a 12-month cycle after migration.
Changing the range is blocked if it would put a recorded payment outside the
cycle. User accounts and financial records are scoped to their group; group
names are returned only to signed-in group users.

Set `SUPER_ADMIN_PHONE` and `SUPER_ADMIN_PASSWORD` in the server environment to
bootstrap the platform administrator account on its first login. Choose a phone
number not already used by a group account. The super-admin can suspend or
reactivate groups, set or clear a subscription expiry date, and reset manager
passwords. A group manager can reset passwords for users in their own group.
Share temporary passwords with users through a separate secure channel.

Existing groups remain active with no subscription expiry after migration.
Suspended and expired groups are blocked at sign-in and on subsequent requests.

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
changes, expenses, cycle settlements, and member payout records.

After the configured cycle end date, the manager can preview the share-out in
Settings and confirm it once. The preview distributes collected loan interest
and paid penalties, less recorded expenses, by shares actually paid. Unpaid
loans and penalties are deducted from each member's amount; any remaining debt,
cash shortfall, cash difference, and rounding difference are retained in the
settlement history. The system subscription, manager reward, and treasurer
reward each charge 5,000 RWF from profit, allocated by paid shares with
rounding that totals exactly 15,000 RWF. The manager and treasurer each receive
their 5,000 RWF reward in addition to their net share-out; the 5,000 RWF system
subscription is paid from group cash. Closeout is blocked when profit after
expenses is below 15,000 RWF; charges are never taken from savings. Expense
and settlement records are kept in Firestore and cannot be deleted through the
app.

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
