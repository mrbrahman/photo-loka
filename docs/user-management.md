# User management

Accounts are created and managed by an admin from **Admin > Users** (works on a
phone: tap a user to get their actions). There is no self-signup.

Roles: `admin` (everything, including the Admin screens) and `user` (the whole
library, no Admin screens).

## Admin > Users
- **Add user**: username (3-32 letters, digits, `.`, `_`, `-`), optional email,
  role and a temporary password. The user must change that password at their
  first login. The **Generate** button makes a readable random one.
- **Edit details**: username, email, role (you cannot change your own role).
- **Reset password**: sets a new temporary password. The user is logged out
  everywhere and must choose a new password at next login. Also clears a lock.
- **Unlock account**: a user is locked after 5 failed logins and stays locked
  until an admin unlocks them.
- **Disable / enable account**: a disabled user cannot log in, is logged out
  everywhere, and their API tokens are deleted. Nothing else is deleted.
- **API tokens**: list and revoke any user's tokens.

Role changes, disabling and forced password changes take effect on the user's
next request (the server checks the account on every request, not only when the
login token expires).

## My Account
Every user has **My Account** (user menu, top right):
- **Profile**: change your email. The email is only stored for now; nothing is
  sent to it.
- **Change password**: requires the current password and logs out all your
  other devices.
- **Sessions**: the devices you are logged in on (view only).
- **API tokens**: create, list and revoke tokens for scripts. A token is shown
  once when created. Use it like this:
  ```bash
  curl -H "Authorization: Bearer <token>" http://localhost:9000/api/admin/getIndexerStatus
  ```
  Or place the authorization in `.curlrc`. Tokens are stored hashed, can be
  revoked at any time, and stop working if the account is disabled.

## CLI
The CLI works without the server running. It is how you create the first admin
and how you recover when no admin can log in:

```bash
# Create admin user (CLI-created accounts are not forced to change the password)
photo-loka create-user --username admin --password pass123 --role admin

# Create regular user, with an optional email
photo-loka create-user --username john --password pass123 --role user --email john@example.com

# Unlock a locked account
photo-loka unlock-user --username john

# Recovery: set a new temporary password (e.g. the only admin forgot theirs).
# Also clears a lock and logs the user out everywhere; they must choose a new
# password at next login.
photo-loka reset-password --username admin --password temp-pass-123
```

API tokens are created in My Account (there is no CLI for them).

**Note**: tokens made by older versions were self-contained JWTs. They keep
working until they expire, but cannot be listed or revoked. Changing
`JWT_SECRET` invalidates them (and logs everybody out).
