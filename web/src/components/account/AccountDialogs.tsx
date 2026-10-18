"use client";

import { useEffect, useState } from "react";
import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from "@mui/material";
import { useApp } from "../AppContext";
import { CloudError, PROVIDER_NAMES, type Provider } from "@/lib/data/cloud";
import { ProviderIcon } from "./ProviderIcon";

const ALL_PROVIDERS: Provider[] = ["google", "discord"];

/** The sign-in methods the server offers (all of them until it has answered). */
function useProviders(open: boolean) {
  const { cloud } = useApp();
  const [providers, setProviders] = useState<Provider[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open || !cloud) return;
    let gone = false;
    setError(null);
    cloud
      .providers()
      .then((p) => !gone && setProviders(p))
      .catch((e) => !gone && setError(e instanceof CloudError ? e.message : "Can't reach the server."));
    return () => {
      gone = true;
    };
  }, [open, cloud]);
  return { providers, error };
}

/** Sign in (or create an account) with Google or Discord. */
export function AuthDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { cloud } = useApp();
  const { providers, error } = useProviders(open);
  const [leaving, setLeaving] = useState<Provider | null>(null);
  useEffect(() => {
    if (!open) setLeaving(null);
  }, [open]);

  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>Sign in</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Typography variant="body2" color="text.secondary">
            With an account you can host and join duels, and keep up to 10 decks on the server. The first sign-in creates the account, named "Player"; you can change the name in Settings, once a day.
          </Typography>
          {error && <Alert severity="error">{error}</Alert>}
          {!providers && !error && (
            <Box sx={{ display: "grid", placeItems: "center", py: 1 }}>
              <CircularProgress size={24} />
            </Box>
          )}
          {providers && !providers.length && <Alert severity="warning">Sign-in isn&apos;t set up on this server.</Alert>}
          {!!providers?.length && (
            <Stack direction="row" spacing={1.5}>
              {providers.map((p) => (
                <Button
                  key={p}
                  variant="outlined"
                  color="inherit"
                  disabled={!cloud || !!leaving}
                  onClick={() => {
                    setLeaving(p);
                    cloud?.startSignIn(p);
                  }}
                  aria-label={`Continue with ${PROVIDER_NAMES[p]}`}
                  title={`Continue with ${PROVIDER_NAMES[p]}`}
                  sx={{ flex: 1, py: 1.25 }}
                >
                  {leaving === p ? <CircularProgress size={22} color="inherit" /> : <ProviderIcon provider={p} size={26} />}
                </Button>
              ))}
            </Stack>
          )}
          <Typography variant="caption" color="text.secondary">
            We only get an id for your {providers?.length === 1 ? PROVIDER_NAMES[providers[0]] : "Google or Discord"} account: no e-mail, name or picture. Accounts not used for 90 days are deleted together with their decks.
          </Typography>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
      </DialogActions>
    </Dialog>
  );
}

/** The signed-in account: duelist name, sign-in methods, sign out, delete. */
export function AccountSection() {
  const { cloud, user, signedIn, signOut, confirmLeave } = useApp();
  const { providers: offered } = useProviders(!!user);
  const [name, setName] = useState(user?.username ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  useEffect(() => setName(user?.username ?? ""), [user?.username]);
  if (!user) return null;

  const renameAfter = user.renameAfter ? new Date(user.renameAfter) : null;
  const canRename = !renameAfter || renameAfter.getTime() <= Date.now();
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof CloudError ? e.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack spacing={1.5} sx={{ mt: 1 }}>
      {error && <Alert severity="error">{error}</Alert>}
      <Stack
        direction="row"
        spacing={1}
        sx={{ alignItems: "flex-start" }}
        component="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!cloud || name.trim() === user.username) return;
          run(async () => signedIn(await cloud.rename(name.trim())));
        }}
      >
        <TextField
          size="small"
          label="Duelist name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          disabled={!canRename || busy}
          helperText={canRename ? "3-19 characters: letters, digits, _ . -  (once a day)" : `You can change it again ${renameAfter!.toLocaleString()}`}
          slotProps={{ htmlInput: { maxLength: 19 } }}
          sx={{ flex: 1 }}
        />
        <Button type="submit" variant="outlined" disabled={!canRename || busy || !name.trim() || name.trim() === user.username} sx={{ mt: "4px" }}>
          Save
        </Button>
      </Stack>
      <Box>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>
          Sign in with
        </Typography>
        {ALL_PROVIDERS.filter((p) => user.providers.includes(p) || offered?.includes(p)).map((p) => {
          const linked = user.providers.includes(p);
          return (
            <Stack key={p} direction="row" spacing={1} sx={{ alignItems: "center", py: 0.25 }}>
              <Stack direction="row" spacing={1} sx={{ flex: 1, alignItems: "center" }}>
                <ProviderIcon provider={p} size={20} />
                <Typography variant="body2" color="text.secondary">
                  {linked ? "linked" : "not linked"}
                </Typography>
              </Stack>
              {linked ? (
                <Button
                  size="small"
                  color="inherit"
                  disabled={busy || user.providers.length < 2}
                  title={user.providers.length < 2 ? "Your only way to sign in: link another one first" : undefined}
                  onClick={() => cloud && run(async () => signedIn(await cloud.unlink(p)))}
                >
                  Unlink
                </Button>
              ) : (
                <Button size="small" variant="outlined" disabled={busy || !cloud} onClick={() => cloud && run(() => cloud.startLink(p))}>
                  Link
                </Button>
              )}
            </Stack>
          );
        })}
        {!user.providers.length && (
          <Alert severity="warning" sx={{ mt: 1 }}>
            This account was made with a password, which is no longer used. Link Google or Discord now to keep it and its decks; once you sign out, there is no way back in.
          </Alert>
        )}
      </Box>
      <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
        <Button size="small" variant="outlined" onClick={async () => {
            if (await confirmLeave()) await signOut();
          }}>
          Sign out
        </Button>
        <Button size="small" color="error" onClick={() => setDeleteOpen(true)}>
          Delete account
        </Button>
      </Stack>
      <DeleteAccountDialog open={deleteOpen} onClose={() => setDeleteOpen(false)} onDeleted={() => setDeleteOpen(false)} />
    </Stack>
  );
}

/** Deletes the account and its decks (asks to type the duelist name). */
export function DeleteAccountDialog({ open, onClose, onDeleted }: { open: boolean; onClose: () => void; onDeleted: () => void }) {
  const { cloud, user, signOut } = useApp();
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) {
      setTyped("");
      setError(null);
    }
  }, [open]);
  const matches = !!user && typed.trim().toLowerCase() === user.username.toLowerCase();
  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>Delete your account?</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Typography variant="body2">
            This deletes the account and all its decks. It can&apos;t be undone. Type your duelist name, <b>{user?.username}</b>, to confirm.
          </Typography>
          {error && <Alert severity="error">{error}</Alert>}
          <TextField label="Duelist name" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          color="error"
          variant="contained"
          disabled={busy || !matches || !cloud}
          onClick={async () => {
            if (!cloud) return;
            setBusy(true);
            setError(null);
            try {
              await cloud.deleteAccount(typed.trim());
              await signOut();
              onDeleted();
            } catch (e) {
              setError(e instanceof CloudError ? e.message : "Something went wrong.");
            } finally {
              setBusy(false);
            }
          }}
        >
          Delete account
        </Button>
      </DialogActions>
    </Dialog>
  );
}
