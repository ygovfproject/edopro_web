# Proxy on Oracle Cloud (Always Free)

Creates one Always Free VM running two services behind Caddy (automatic HTTPS,
WebSockets), plus the network it needs:

- **edopro-proxy** (`/opt/edopro-proxy`, port 7000): the WebSocket bridge and room lists.
- **edopro-api** (`/opt/edopro-api`, port 7001): accounts (sign-in with Google or Discord)
  and cloud decks, with its SQLite database on the VM's own disk.

Caddy sends `/api/auth/*` and `/api/decks*` to the API and everything else to the proxy, so
both share one address. Each service runs as its own user; the proxy can't read the
database or the API's secrets. Terraform runs on your PC with your own OCI API key; no
credentials are stored in the repository.

## One-time setup

1. **Oracle account**: sign up at https://signup.oraclecloud.com. Pick your
   *home region* carefully: Always Free Arm VMs only run there.
2. **API key**: in the console, Profile (top right) → *My profile* → *API keys* →
   *Add API key* → *Generate API key pair* → download the private key → *Add*.
   Copy the "Configuration file preview" into `%USERPROFILE%\.oci\config` and set
   `key_file` to where you saved the private key, e.g.
   `key_file=C:\Users\you\.oci\oci_api_key.pem`.
3. **Terraform**: `winget install Hashicorp.Terraform`
4. **SSH key** (if you don't have one): `ssh-keygen -t ed25519`
5. `copy terraform.tfvars.example terraform.tfvars` and fill in `region`,
   `compartment_ocid` (your tenancy OCID, shown in the config preview) and
   `allowed_origins` (your web app's address).
6. **Sign-in providers** (optional; without them nobody can sign in): create a Google OAuth
   client and a Discord application (see the main README, "Setting up the sign-in
   providers") and put their IDs and secrets in `terraform.tfvars`:
   `google_client_id`, `google_client_secret`, `discord_client_id`,
   `discord_client_secret`. Register the URIs from the `oauth_redirect_uris` output at each
   provider (run `terraform output oauth_redirect_uris` after the first apply).

## Deploy

```bat
cd infra\oracle
terraform init
terraform apply
```

Terraform prints `proxy_url`. The server needs 3–5 minutes after creation to
install Node.js and Caddy and get a certificate. Then open `health_check` in a
browser; it should show `{"ok":true,...}`.

Put the URL in `web/.env` and rebuild the site:

```
NEXT_PUBLIC_PROXY_URL=https://1-2-3-4.sslip.io
```

## Notes

- **Hostname**: by default `<ip>.sslip.io`, a free wildcard DNS that maps to the
  IP, so Let's Encrypt can issue a certificate without owning a domain. To use
  your own domain, point an A record at the IP and set `domain` before `apply`.
- **"Out of host capacity"**: Arm capacity is often short. Try
  `availability_domain_index = 1` or `2`, retry later, or use
  `shape = "VM.Standard.E2.1.Micro"` (x86, 1 GB RAM, still plenty for the proxy).
- **Updating**: `terraform apply`. The `proxy_deploy` step uploads the current proxy and
  API code, their configs (built from `terraform.tfvars`), the systemd services, Caddy's
  routing and the maintenance timer over SSH and restarts both services, whenever any of
  them changed. It uses `ssh_private_key_path` (default `~/.ssh/id_ed25519`). It changes
  nothing in Oracle Cloud and never replaces the VM. Restarting the proxy drops live duels,
  so apply when nobody is playing.
  Don't edit `/opt/edopro-proxy/config.json` or `/opt/edopro-api/config.json` by hand: the
  next apply overwrites them.
- **Secrets**: the sign-in client secrets go from `terraform.tfvars` into
  `/opt/edopro-api/config.json` (mode 600, owned by the API's user) over SSH only. They are
  kept out of the instance's cloud-init metadata, and Terraform shows them as
  `(sensitive value)`. They are stored in `terraform.tfstate` on your PC (like every value
  Terraform manages), which is git-ignored: keep it private.
- **Accounts database**: `/var/lib/edopro-api/accounts.db` (owned by the API's user, not
  reachable over the network; no extra ports are opened). The first apply after the split
  moves it there from `/var/lib/edopro-proxy/` (with its backups) and migrates it: the
  password column is dropped, accounts, sessions and decks are kept.
- **Looking into the database** (over SSH; the database is a file, there is no port to
  connect to). Ubuntu doesn't ship the `sqlite3` tool, so install it once:

  ```bash
  ssh ubuntu@<ip>
  sudo apt-get install -y sqlite3
  ```

  Then open the database **as the API's user** (`edoapi`). Opening it as root or `ubuntu`
  can leave root-owned `accounts.db-wal` / `-shm` files that the API then can't open:

  ```bash
  # Read-only: safe while the API is running.
  sudo -u edoapi sqlite3 -readonly -header -column /var/lib/edopro-api/accounts.db
  ```

  ```sql
  .tables
  SELECT id, username, datetime(created_at/1000, 'unixepoch') AS created,
         datetime(last_active_at/1000, 'unixepoch') AS last_active FROM users;
  SELECT provider, user_id, datetime(created_at/1000, 'unixepoch') AS linked FROM identities;
  SELECT user_id, COUNT(*) AS decks FROM decks GROUP BY user_id;
  .quit
  ```

  To change data (e.g. delete an account by hand), open it without `-readonly` and turn
  foreign keys on first, or the account's sign-ins, sessions and decks stay behind:

  ```bash
  sudo -u edoapi sqlite3 /var/lib/edopro-api/accounts.db
  ```

  ```sql
  PRAGMA foreign_keys = ON;
  DELETE FROM users WHERE id = 42;   -- sign-ins, sessions and decks go with it
  .quit
  ```

  Writes are safe while the API runs (SQLite locks the file; the API waits up to 5 s).
  Times are milliseconds since 1970 (UTC). To browse it on your PC instead, copy a backup
  over (`sudo cp /var/lib/edopro-api/backups/<newest>.db /tmp/ && sudo chmod 644 /tmp/<newest>.db`,
  then `scp ubuntu@<ip>:/tmp/<newest>.db .` and delete the `/tmp` copy) and open it with
  [DB Browser for SQLite](https://sqlitebrowser.org/).
- **Log retention**: 14 days at most (`/etc/systemd/journald.conf.d/edopro.conf`), as the
  privacy policy says: the proxy logs client IP addresses per connection.
- **Daily maintenance** (`edopro-maintenance.timer`, around 03:30 server time): deletes
  accounts inactive for 90 days with their decks and sessions, deletes expired sessions,
  and backs up the database to `/var/lib/edopro-api/backups/` (newest 7 kept). Check it
  with `systemctl list-timers edopro-maintenance.timer` and
  `journalctl -u edopro-maintenance`; run it now with
  `sudo systemctl start edopro-maintenance`.
- **Backups** stay on the VM's disk, so they protect against mistakes and corruption, not
  against losing the VM. To keep a copy elsewhere:
  `scp ubuntu@<ip>:/var/lib/edopro-api/backups/<newest>.db .` (needs `sudo cp` to a
  readable place first, the folder is private). To restore: stop `edopro-api`, replace
  `accounts.db` with the backup (and delete `accounts.db-wal` / `-shm`), start it again.
  Deleted accounts remain in the backups for up to 7 days; copies you keep elsewhere hold
  them for as long as you keep those copies.
- **Node.js**: the deploy step upgrades Node to 22.13+ (needed for `node:sqlite`) if the VM
  has an older version.
- **Logs**: `ssh ubuntu@<ip>` then `journalctl -u edopro-proxy -f` or
  `journalctl -u edopro-api -f`, setup log in
  `/var/log/cloud-init-output.log`.
- **Remove everything**: `terraform destroy`.
- Keep `terraform.tfstate` (it's how Terraform knows what it created); it's in
  `.gitignore`.
