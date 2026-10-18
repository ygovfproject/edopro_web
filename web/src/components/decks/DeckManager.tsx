"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Paper,
  Snackbar,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import UploadFileIcon from "@mui/icons-material/UploadFile";
import ContentPasteIcon from "@mui/icons-material/ContentPaste";
import DeleteIcon from "@mui/icons-material/Delete";
import DownloadIcon from "@mui/icons-material/Download";
import SaveIcon from "@mui/icons-material/Save";
import EditIcon from "@mui/icons-material/Edit";
import SortIcon from "@mui/icons-material/Sort";
import ShuffleIcon from "@mui/icons-material/Shuffle";
import ClearAllIcon from "@mui/icons-material/ClearAll";
import LinkIcon from "@mui/icons-material/Link";
import { useApp } from "../AppContext";
import CardDetail from "../CardDetail";
import { clearLegacyLocalDecks, deckFromText, deckName, legacyLocalDecks, unknownCards, type DeckUpload, type StoredDeck } from "@/lib/data/decks";
import { CloudError } from "@/lib/data/cloud";
import { toYdk, type Deck } from "@/lib/protocol/ydk";
import { copyDeck, deckProblems, emptyDeck, sameDeck, shuffleDeck, sortDeck, toYdke } from "@/lib/data/deckedit";
import { DeckEditor, addCard } from "./DeckEditor";
import { SearchFilters, SearchResults, useCardSearch } from "./CardSearch";
import type { DragData } from "./dnd";

type Message = { kind: "success" | "error" | "info"; text: string };

/**
 * Compact form controls for the top panels (deck controls and filters), so the deck below
 * gets more room: ~30px fields, smaller text, slimmer buttons.
 */
const DENSE = {
  "& .MuiInputBase-root": { fontSize: 13 },
  "& .MuiInputBase-input": { py: "5px", px: "10px" },
  "& .MuiAutocomplete-inputRoot .MuiInputBase-input": { py: "1px !important" },
  "& .MuiInputLabel-root": { fontSize: 13 },
  "& .MuiInputLabel-root:not(.MuiInputLabel-shrink)": { transform: "translate(11px, 6px) scale(1)" },
  "& .MuiButton-root": { py: "1px", fontSize: 12, minHeight: 26 },
  "& .MuiButton-startIcon > *:nth-of-type(1)": { fontSize: 16 },
  "& .MuiFormControlLabel-label": { fontSize: 13 },
  "& .MuiCheckbox-root": { p: "3px" },
  "& .MuiChip-root": { height: 22, fontSize: 12 },
} as const;

const BANLIST_KEY = "edopro-web:deckBanlist";

function readBanlistChoice(): string | null {
  try {
    return localStorage.getItem(BANLIST_KEY);
  } catch {
    return null;
  }
}

function writeBanlistChoice(name: string) {
  try {
    localStorage.setItem(BANLIST_KEY, name);
  } catch {
    /* storage unavailable */
  }
}

/**
 * The signed-in player's decks, stored on the server only, with a deck editor laid out like
 * EDOPro's: card details on the left, the deck in the middle, card search on the right.
 * Changes are saved only with Save; leaving with unsaved changes asks first.
 */
export default function DeckManager() {
  const { res, decks, deckLimit, decksLoading, uploadDeck, saveDeck, deleteDeck, user, setLeaveGuard } = useApp();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = decks.find((d) => d.id === selectedId) ?? decks[0] ?? null;
  /** The deck as last loaded or saved, and the copy being edited. */
  const [base, setBase] = useState<Deck | null>(null);
  const [work, setWork] = useState<Deck | null>(null);
  const loadedId = useRef<string | null>(null);
  useEffect(() => {
    if (!selected) {
      loadedId.current = null;
      setBase(null);
      setWork(null);
      return;
    }
    if (loadedId.current === selected.id) return;
    loadedId.current = selected.id;
    setBase(copyDeck(selected.deck));
    setWork(copyDeck(selected.deck));
  }, [selected]);
  const dirty = !!work && !!base && !sameDeck(work, base);

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [hover, setHover] = useState(0);
  const [newOpen, setNewOpen] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<StoredDeck | null>(null);
  /** "Save changes?" while something wants to leave this deck. */
  const [leaving, setLeaving] = useState<((ok: boolean) => void) | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const full = decks.length >= deckLimit;

  // The middle column's height, so the deck fits in it (wide screens only; narrow ones scroll).
  const centerRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);
  const [centerH, setCenterH] = useState(0);
  const hasDeck = !!selected && !!work;
  useEffect(() => {
    const el = centerRef.current;
    if (!el) return;
    // Room for the deck: the panel minus its padding and the deck name line.
    const measure = () => {
      if (!window.matchMedia("(min-width: 1200px)").matches) return setCenterH(0);
      const style = getComputedStyle(el);
      const pad = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      const title = titleRef.current ? titleRef.current.getBoundingClientRect().height + 8 : 40;
      setCenterH(Math.floor(el.clientHeight - pad - title));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, [hasDeck, decks.length]);

  /* ---------- banlist ---------- */

  const [banlistName, setBanlistName] = useState<string | null>(null);
  useEffect(() => setBanlistName(readBanlistChoice()), []);
  const banlist = useMemo(() => {
    const lists = res?.banlists ?? [];
    if (banlistName === "") return null;
    return lists.find((b) => b.name === banlistName) ?? lists[0] ?? null;
  }, [res, banlistName]);
  const search = useCardSearch(banlist);
  const problems = useMemo(() => (work && res ? deckProblems(work, res.cards, banlist) : []), [work, res, banlist]);
  const unknown = useMemo(() => (work && res ? unknownCards(work, res.cards) : []), [work, res]);

  /* ---------- saving and leaving ---------- */

  const save = useCallback(async (): Promise<boolean> => {
    if (!selected || !work || !dirty) return true;
    setBusy(true);
    try {
      await saveDeck(selected.id, selected.name, toYdk(work));
      setBase(copyDeck(work));
      setMessage({ kind: "success", text: `Saved "${selected.name}".` });
      return true;
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof CloudError ? e.message : "Couldn't save the deck." });
      return false;
    } finally {
      setBusy(false);
    }
  }, [selected, work, dirty, saveDeck]);

  /** Resolves true when it's fine to leave this deck (saved, discarded, or nothing to save). */
  const askLeave = useCallback((): Promise<boolean> => {
    if (!dirty) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => setLeaving(() => resolve));
  }, [dirty]);

  // The rest of the app (tabs, sign out) asks before leaving with unsaved changes.
  useEffect(() => {
    setLeaveGuard(dirty ? askLeave : null);
    return () => setLeaveGuard(null);
  }, [dirty, askLeave, setLeaveGuard]);

  // Closing or reloading the page: the browser asks.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // Ctrl+S saves.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (dirty && !busy) save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dirty, busy, save]);

  /** Opens another deck (asks first if this one has unsaved changes). */
  const open = async (id: string) => {
    if (id === selected?.id) return;
    if (!(await askLeave())) return;
    loadedId.current = null;
    setSelectedId(id);
  };

  /* ---------- deck list operations ---------- */

  /** Uploads one by one (the server allows 10 writes a minute and 10 decks). */
  const upload = async (items: DeckUpload[], failed: string[] = []): Promise<DeckUpload[]> => {
    const done: DeckUpload[] = [];
    if (!items.length && !failed.length) return done;
    if (items.length && !(await askLeave())) return done;
    setBusy(true);
    setMessage(null);
    let added = 0;
    let lastId: string | null = null;
    const errors = [...failed.map((f) => `${f}: not a .ydk deck`)];
    try {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        try {
          lastId = (await uploadDeck(item.name, item.ydk)).id;
          added++;
          done.push(item);
        } catch (e) {
          errors.push(`${item.name}: ${e instanceof CloudError ? e.message : "upload failed"}`);
          // At the deck limit, rate limited or signed out: the rest would fail the same way.
          if (e instanceof CloudError && (e.status === 409 || e.status === 429 || e.status === 401)) {
            const rest = items.length - i - 1;
            if (rest > 0) errors.push(`${rest} more not uploaded.`);
            break;
          }
        }
      }
    } finally {
      setBusy(false);
    }
    if (lastId) {
      loadedId.current = null;
      setSelectedId(lastId);
    }
    const ok = added ? `Uploaded ${added} deck${added === 1 ? "" : "s"}.` : "";
    setMessage(errors.length ? { kind: "error", text: [ok, ...errors].filter(Boolean).join(" ") } : { kind: "success", text: ok });
    return done;
  };

  const onFiles = async (files: FileList | null) => {
    if (!files) return;
    const items: DeckUpload[] = [];
    const failed: string[] = [];
    for (const f of Array.from(files)) {
      const d = deckFromText(f.name, await f.text());
      if (d) items.push(d);
      else failed.push(f.name);
    }
    if (fileRef.current) fileRef.current.value = "";
    await upload(items, failed);
  };

  const create = async (name: string) => {
    if (!(await askLeave())) return;
    setBusy(true);
    try {
      const d = await uploadDeck(deckName(name), toYdk(emptyDeck()));
      loadedId.current = null;
      setSelectedId(d.id);
      setMessage({ kind: "success", text: `Created "${d.name}".` });
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof CloudError ? e.message : "Couldn't create the deck." });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (d: StoredDeck) => {
    setBusy(true);
    try {
      await deleteDeck(d.id);
      loadedId.current = null;
      setSelectedId(null);
      setMessage({ kind: "info", text: `Deleted "${d.name}".` });
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof CloudError ? e.message : "Couldn't delete the deck." });
    } finally {
      setBusy(false);
    }
  };

  const download = () => {
    if (!selected || !work) return;
    // Unchanged: the .ydk exactly as stored; otherwise the deck as it is now.
    const text = dirty ? toYdk(work) : selected.ydk;
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${selected.name}.ydk`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const copyYdke = async () => {
    if (!work) return;
    try {
      await navigator.clipboard.writeText(toYdke(work));
      setMessage({ kind: "success", text: "Copied the ydke:// link." });
    } catch {
      setMessage({ kind: "error", text: "Couldn't copy to the clipboard." });
    }
  };

  /* ---------- editing ---------- */

  const onAdd = useCallback(
    (code: number, toSide: boolean) => {
      if (!res) return;
      setWork((w) => {
        if (!w) return w;
        const r = addCard(w, code, res.cards, toSide);
        if (typeof r === "string") {
          setMessage({ kind: "error", text: r });
          return w;
        }
        return r;
      });
    },
    [res],
  );
  const onRemoveDrop = useCallback((d: DragData) => {
    if (d.from === "search") return;
    setWork((w) => {
      if (!w || w[d.from][d.index] !== d.code) return w;
      const next = copyDeck(w);
      next[d.from].splice(d.index, 1);
      return next;
    });
  }, []);
  const onError = useCallback((text: string) => setMessage({ kind: "error", text }), []);

  if (!user) return null;

  /** Deck controls: banlist and deck, then the deck's buttons. */
  const controls = (
    <Stack spacing={0.75}>
      <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
        <TextField
          select
          size="small"
          fullWidth
          label="Banlist"
          value={banlist?.name ?? ""}
          onChange={(e) => {
            setBanlistName(e.target.value);
            writeBanlistChoice(e.target.value);
          }}
        >
          <MenuItem value="">No banlist</MenuItem>
          {(res?.banlists ?? []).map((b) => (
            <MenuItem key={b.name} value={b.name}>
              {b.name}
            </MenuItem>
          ))}
        </TextField>
        {work && (
          <Tooltip title={problems.length ? problems.join("\n") : "Legal for this banlist"} slotProps={{ tooltip: { sx: { whiteSpace: "pre-line" } } }}>
            <Chip size="small" color={problems.length ? "warning" : "success"} variant="outlined" label={problems.length ? `Not legal (${problems.length})` : "Legal"} />
          </Tooltip>
        )}
      </Stack>
      <TextField
        select
        size="small"
        fullWidth
        label={`Deck (${decks.length}/${deckLimit})`}
        value={selected?.id ?? ""}
        onChange={(e) => open(e.target.value)}
        disabled={!decks.length || busy}
      >
        {decks.map((d) => (
          <MenuItem key={d.id} value={d.id}>
            {d.name}
            {d.id === selected?.id && dirty ? " •" : ""}
          </MenuItem>
        ))}
      </TextField>
      <Stack direction="row" spacing={0.5} useFlexGap sx={{ alignItems: "center", flexWrap: "wrap" }}>
        <Button variant="contained" size="small" startIcon={<SaveIcon />} onClick={save} disabled={!dirty || busy} sx={{ mr: 0.5 }}>
          Save
        </Button>
        <Tool label="New" title="New deck" icon={<AddIcon />} onClick={() => setNewOpen(true)} disabled={busy || full} />
        <Tool label="Upload" title="Upload .ydk files" icon={<UploadFileIcon />} onClick={() => fileRef.current?.click()} disabled={busy || full} />
        <Tool label="Paste" title="Paste ydke:// or .ydk text" icon={<ContentPasteIcon />} onClick={() => setPasteOpen(true)} disabled={busy || full} />
        <Tool label="Rename" title="Rename" icon={<EditIcon />} onClick={() => setRenameOpen(true)} disabled={!selected || busy} />
        <Tool label="Delete" title="Delete deck" icon={<DeleteIcon />} onClick={() => selected && setConfirmDelete(selected)} disabled={!selected || busy} />
        <input ref={fileRef} type="file" accept=".ydk,text/plain" multiple hidden onChange={(e) => onFiles(e.target.files)} />
        {busy && <CircularProgress size={18} sx={{ ml: 0.5 }} />}
      </Stack>
      <Stack direction="row" spacing={0.5} useFlexGap sx={{ alignItems: "center", flexWrap: "wrap" }}>
        <Tool label="Sort" title="Sort" icon={<SortIcon />} onClick={() => res && setWork((w) => (w ? sortDeck(w, res.cards) : w))} disabled={!work} />
        <Tool label="Shuffle" title="Shuffle the Main Deck" icon={<ShuffleIcon />} onClick={() => setWork((w) => (w ? shuffleDeck(w) : w))} disabled={!work} />
        <Tool label="Clear" title="Clear (empty the deck)" icon={<ClearAllIcon />} onClick={() => setWork((w) => (w ? emptyDeck() : w))} disabled={!work} />
                <Tool label=".ydk" title="Download .ydk" icon={<DownloadIcon />} onClick={download} disabled={!work} />
        <Tool label="ydke" title="Copy ydke:// link" icon={<LinkIcon />} onClick={copyYdke} disabled={!work} />
      </Stack>
    </Stack>
  );

  return (
    <>
      {/* Outside the Stack: as a Stack child it would add spacing above the page while open. */}
      <Snackbar
        key={message?.text}
        open={!!message}
        autoHideDuration={message?.kind === "error" ? 4000 : 2000}
        onClose={(_, reason) => reason !== "clickaway" && setMessage(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      >
        <Alert severity={message?.kind ?? "info"} variant="filled" onClose={() => setMessage(null)} sx={{ maxWidth: 560 }}>
          {message?.text}
        </Alert>
      </Snackbar>
    <Stack spacing={1.5}>
      <LegacyDecks busy={busy} full={full} room={Math.max(0, deckLimit - decks.length)} upload={upload} />
      {unknown.length > 0 && (
        <Alert severity="warning">
          {unknown.length} card{unknown.length === 1 ? " is" : "s are"} not in the loaded database:{" "}
          {unknown.slice(0, 8).map((c) => (
            <Chip key={c} size="small" label={c} sx={{ mr: 0.5 }} />
          ))}
        </Alert>
      )}
      {/* 1: card view | 2: deck management (controls + filters on top; deck + results below). */}
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", lg: "250px minmax(0, 1fr)" },
          gap: 2,
          // Fills the window on wide screens; each area scrolls by itself.
          height: { lg: "calc(100vh - 110px)" },
          minHeight: { lg: 600 },
        }}
      >
        <Paper variant="outlined" sx={{ display: { xs: "none", lg: "block" }, overflow: "hidden", minHeight: 0 }}>
          <CardDetail code={hover} imageWidth={226} />
        </Paper>
        <Box sx={{ display: "grid", gridTemplateRows: { lg: "auto minmax(0, 1fr)" }, gap: 2, minHeight: 0 }}>
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "minmax(260px, 1fr) minmax(0, 2fr)" }, gap: 2 }}>
            <Paper variant="outlined" sx={{ p: 1, ...DENSE }}>
              {controls}
            </Paper>
            <Paper variant="outlined" sx={{ p: 1, ...DENSE }}>
              <SearchFilters search={search} />
            </Paper>
          </Box>
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "minmax(0, 1fr) 340px" }, gap: 2, minHeight: 0 }}>
            <Paper ref={centerRef} variant="outlined" sx={{ p: 1.5, overflowY: { xs: "auto", lg: "hidden" }, minHeight: 0 }}>
              {!selected || !work ? (
                <Box sx={{ p: 4, textAlign: "center" }}>
                  {decksLoading ? (
                    <CircularProgress size={24} />
                  ) : (
                    <Typography color="text.secondary">No decks yet. Create one, or upload the .ydk files from your EDOPro deck folder.</Typography>
                  )}
                </Box>
              ) : (
                <>
                  <Typography ref={titleRef} variant="h6" sx={{ fontWeight: 700, mb: 1 }} noWrap>
                    {selected.name}
                    {dirty && (
                      <Typography component="span" variant="body2" color="warning.main" sx={{ ml: 1 }}>
                        unsaved changes
                      </Typography>
                    )}
                  </Typography>
                  <DeckEditor deck={work} onChange={setWork} banlist={banlist} onHover={setHover} onError={onError} fitHeight={centerH || undefined} />
                </>
              )}
            </Paper>
            <Paper variant="outlined" sx={{ p: 1, minHeight: { xs: 420, md: 0 }, display: "flex", flexDirection: "column" }}>
              <SearchResults search={search} banlist={banlist} onHover={setHover} onAdd={onAdd} onRemove={onRemoveDrop} />
            </Paper>
          </Box>
        </Box>
      </Box>

      <NameDialog
        open={newOpen}
        title="New deck"
        action="Create"
        initial="New deck"
        onClose={() => setNewOpen(false)}
        onDone={(name) => {
          setNewOpen(false);
          create(name);
        }}
      />
      <NameDialog
        open={renameOpen}
        title="Rename deck"
        action="Rename"
        initial={selected?.name ?? ""}
        onClose={() => setRenameOpen(false)}
        onDone={async (name) => {
          setRenameOpen(false);
          if (!selected || deckName(name) === selected.name) return;
          setBusy(true);
          try {
            // Renaming keeps the saved contents; unsaved changes stay unsaved.
            await saveDeck(selected.id, deckName(name), selected.ydk);
            setMessage({ kind: "success", text: `Renamed to "${deckName(name)}".` });
          } catch (e) {
            setMessage({ kind: "error", text: e instanceof CloudError ? e.message : "Couldn't rename the deck." });
          } finally {
            setBusy(false);
          }
        }}
      />
      <Dialog open={!!confirmDelete} onClose={() => setConfirmDelete(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Delete this deck?</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            &quot;{confirmDelete?.name}&quot; will be deleted from your account{dirty ? ", with its unsaved changes" : ""}. This can&apos;t be undone; download the .ydk
            first if you want to keep a copy.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmDelete(null)}>Cancel</Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => {
              const d = confirmDelete;
              setConfirmDelete(null);
              if (d) remove(d);
            }}
          >
            Delete
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog open={!!leaving} onClose={() => (leaving?.(false), setLeaving(null))} maxWidth="xs" fullWidth>
        <DialogTitle>Save changes?</DialogTitle>
        <DialogContent>
          <Typography variant="body2">&quot;{selected?.name}&quot; has unsaved changes.</Typography>
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => {
              leaving?.(false);
              setLeaving(null);
            }}
          >
            Cancel
          </Button>
          <Button
            color="error"
            onClick={() => {
              if (base) setWork(copyDeck(base));
              leaving?.(true);
              setLeaving(null);
            }}
          >
            Don&apos;t save
          </Button>
          <Button
            variant="contained"
            onClick={async () => {
              const done = leaving;
              setLeaving(null);
              done?.(await save());
            }}
          >
            Save
          </Button>
        </DialogActions>
      </Dialog>
      <PasteDialog
        open={pasteOpen}
        onClose={() => setPasteOpen(false)}
        onAdd={(d) => {
          setPasteOpen(false);
          upload([d]);
        }}
      />
    </Stack>
    </>
  );
}

function Tool({ label, title, icon, onClick, disabled }: { label: string; title: string; icon: React.ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <Tooltip title={title}>
      <span>
        <Button size="small" variant="outlined" color="inherit" startIcon={icon} onClick={onClick} disabled={disabled} sx={{ textTransform: "none" }}>
          {label}
        </Button>
      </span>
    </Tooltip>
  );
}

/** Decks an earlier version of the site kept in this browser: offer to upload them once. */
function LegacyDecks({ busy, full, room, upload }: { busy: boolean; full: boolean; room: number; upload: (items: DeckUpload[]) => Promise<DeckUpload[]> }) {
  const [legacy, setLegacy] = useState<DeckUpload[]>([]);
  useEffect(() => setLegacy(legacyLocalDecks()), []);
  if (!legacy.length) return null;
  return (
    <Alert
      severity="info"
      action={
        <Stack direction="row" spacing={1}>
          <Button
            color="inherit"
            size="small"
            disabled={busy || full}
            onClick={async () => {
              const done = await upload(legacy.slice(0, room));
              const left = legacy.filter((d) => !done.includes(d));
              if (!left.length) clearLegacyLocalDecks();
              setLegacy(left);
            }}
          >
            Upload
          </Button>
          <Button
            color="inherit"
            size="small"
            disabled={busy}
            onClick={() => {
              clearLegacyLocalDecks();
              setLegacy([]);
            }}
          >
            Discard
          </Button>
        </Stack>
      }
    >
      This browser still has {legacy.length} deck{legacy.length === 1 ? "" : "s"} from before accounts. Upload them to your account?
    </Alert>
  );
}

function NameDialog({
  open,
  title,
  action,
  initial,
  onClose,
  onDone,
}: {
  open: boolean;
  title: string;
  action: string;
  initial: string;
  onClose: () => void;
  onDone: (name: string) => void;
}) {
  const [name, setName] = useState(initial);
  useEffect(() => {
    if (open) setName(initial);
  }, [open, initial]);
  const ok = !!name.trim();
  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <TextField
          autoFocus
          fullWidth
          label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && ok && onDone(name)}
          slotProps={{ htmlInput: { maxLength: 64 } }}
          sx={{ mt: 1 }}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={!ok} onClick={() => onDone(name)}>
          {action}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function PasteDialog({ open, onClose, onAdd }: { open: boolean; onClose: () => void; onAdd: (d: DeckUpload) => void }) {
  const [name, setName] = useState("Pasted deck");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const add = () => {
    const d = deckFromText(name, text);
    if (!d) {
      setError("That doesn't look like a .ydk file or a ydke:// link.");
      return;
    }
    onAdd(d);
    setText("");
    setError(null);
  };
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Paste a deck</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} slotProps={{ htmlInput: { maxLength: 64 } }} />
          <TextField label="ydke:// link or .ydk contents" value={text} onChange={(e) => setText(e.target.value)} multiline minRows={6} />
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button onClick={add} variant="contained" disabled={!text.trim()}>
          Upload
        </Button>
      </DialogActions>
    </Dialog>
  );
}
