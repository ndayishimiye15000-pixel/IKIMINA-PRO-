# IKIMINA PRO: rules for Copilot

Savings and loans management system for Ibimina. One master codebase. Each customer gets an independent Firebase project (no shared customer database).

## Stack
React + Vite + TypeScript + Tailwind (PWA), Firebase Auth, Firestore, Storage, Cloud Functions. pnpm monorepo:
- apps/customer, apps/publisher, functions/, packages/shared, scripts/provision

## Non-negotiable rules
1. Money is stored as integer RWF. Never use floats.
2. Clients NEVER write to financial collections. They call Cloud Functions. Firestore rules deny direct writes.
3. Roles via custom claims: manager, officer, member. Only two admin roles exist. Members are a restricted account type tied to a memberId.
4. Members can read and write only their own records. A member's request (deposit, share purchase, loan application, profile change) is a serviceRequests record with status pending/approved/rejected/completed. It posts to the ledger only after Officer verification, and loans also need Manager approval.
5. A user can never approve their own sensitive transaction.
6. Every posted transaction creates balanced double-entry journal entries. Fix errors by reversal, never by edit or delete.
7. Repayments are idempotent (unique transaction reference). Allocate to principal, interest and charges.
8. Every financial or admin action writes an auditLogs entry (user, action, time, record, old/new values).
9. All UI text goes through i18n, English and Kinyarwanda. Never hardcode strings.
10. Customer-specific Firebase config and secrets come from env, never committed.
11. Every feature ships with security rules, tests and EN/RW strings.
12. Mobile-first UI.

## Finance engine
Flat and reducing-balance interest live in packages/shared with unit tests.
