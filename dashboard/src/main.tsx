import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ThemeProvider, createTheme, styled } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Paper from '@mui/material/Paper';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Chip from '@mui/material/Chip';
import LinearProgress from '@mui/material/LinearProgress';
import CircularProgress from '@mui/material/CircularProgress';
import Alert from '@mui/material/Alert';
import FormControlLabel from '@mui/material/FormControlLabel';
import Collapse from '@mui/material/Collapse';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import Fade from '@mui/material/Fade';
import Tooltip from '@mui/material/Tooltip';
import Switch from '@mui/material/Switch';
import FormGroup from '@mui/material/FormGroup';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import './style.css';

import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import RefreshIcon from '@mui/icons-material/Refresh';
import SearchIcon from '@mui/icons-material/Search';
import MemoryIcon from '@mui/icons-material/Memory';
import GavelIcon from '@mui/icons-material/Gavel';
import SecurityIcon from '@mui/icons-material/Security';
import SwapHorizIcon from '@mui/icons-material/SwapHoriz';
import HandshakeIcon from '@mui/icons-material/Handshake';
import LocalShippingIcon from '@mui/icons-material/LocalShipping';
import TrendingUpIcon from '@mui/icons-material/TrendingUp';
import BoltIcon from '@mui/icons-material/Bolt';
import TimelineIcon from '@mui/icons-material/Timeline';
import ReceiptLongIcon from '@mui/icons-material/ReceiptLong';
import MonitorHeartIcon from '@mui/icons-material/MonitorHeart';

const theme = createTheme({
  palette: {
    mode: 'light',
    primary: { main: '#6366f1', light: '#818cf8', dark: '#4f46e5' },
    secondary: { main: '#64748b' },
    background: { default: '#f8fafc', paper: '#ffffff' },
    success: { main: '#10b981', light: '#d1fae5' },
    warning: { main: '#f59e0b', light: '#fef3c7' },
    error: { main: '#ef4444', light: '#fee2e2' },
    info: { main: '#06b6d4', light: '#cffafe' },
    divider: '#e2e8f0',
    text: { primary: '#0f172a', secondary: '#64748b' },
  },
  typography: {
    fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    fontSize: 13,
    h5: { fontWeight: 700, letterSpacing: '-0.025em' },
    subtitle1: { fontWeight: 600, fontSize: 14 },
    subtitle2: { fontWeight: 600, fontSize: 13 },
    caption: { fontSize: 11, color: '#64748b' },
    overline: { fontWeight: 700, letterSpacing: '0.1em', fontSize: 10 },
  },
  shape: { borderRadius: 12 },
  shadows: [
    'none',
    '0 1px 2px rgba(0,0,0,0.04)',
    '0 1px 3px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.04)',
    '0 4px 6px -1px rgba(0,0,0,0.07), 0 2px 4px -1px rgba(0,0,0,0.04)',
    '0 10px 15px -3px rgba(0,0,0,0.08), 0 4px 6px -2px rgba(0,0,0,0.04)',
    '0 20px 25px -5px rgba(0,0,0,0.08), 0 10px 10px -5px rgba(0,0,0,0.03)',
    ...Array(19).fill('0 20px 25px -5px rgba(0,0,0,0.08), 0 10px 10px -5px rgba(0,0,0,0.03)'),
  ] as any,
});

// Same-origin by default when built for deployment (the ALB routes buyer API
// paths to the buyer service), explicit VITE_BUYER_URL override when needed,
// and localhost for local dev.
const buyerApi = (import.meta.env.VITE_BUYER_URL as string | undefined) || (import.meta.env.DEV ? 'http://localhost:4100' : '');

type SellerInfo = { url: string; products?: number; seller?: string; status: string };
const stages = ['SSP Discovery', 'Gate', 'Score', 'Book', 'Delivery'];
const stageIcons = [<SearchIcon />, <SecurityIcon />, <GavelIcon />, <HandshakeIcon />, <LocalShippingIcon />];
const initialBrief = 'Launch a premium running-shoe campaign for active affluent adults 25–44 in major US markets. Prioritize Sports CTV and premium mid-roll video around live sports. Objective: awareness with strong video completion. Budget: $30,000 for August 2026.';

// Strip CPM-style amounts ("$35 CPM", "max $40", "walkaway of $42") so they can
// never be mistaken for the campaign budget, then read the first standalone
// dollar figure. Mirrors buyer-agent/src/mandate.ts extractBudgetFromBrief.
const CPM_PHRASE_RE = /\$\s?[\d,.]+(?:(?:k|m)\b)?\s*(?:cpm|per\s*mille|cap|ceiling|max(?:imum)?|walkaway|target|floor|price|not\s*to\s*exceed|to\s*exceed)|(?:cpm|per\s*mille|cap|ceiling|max(?:imum)?|walkaway|target|floor|price|not\s*to\s*exceed|to\s*exceed)\s*(?:of|at|is|:)?\s*\$\s?[\d,.]+(?:(?:k|m)\b)?/gi;

function budgetFromBrief(text: string): number | undefined {
  const noCpm = text.replace(CPM_PHRASE_RE, '');
  const m = noCpm.match(/(?:\$|usd\s*)\s?([\d,.]+)\s?(k|m|lakh|lakhs)?(?![a-z])/i);
  if (!m) return undefined;
  const base = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(base) || base <= 0) return undefined;
  const s = m[2]?.toLowerCase();
  if (s === 'k') return base * 1000;
  if (s === 'm') return base * 1000000;
  if (s === 'lakh' || s === 'lakhs') return base * 100000;
  return base;
}

/* ─── styled primitives ─── */
const GlassCard = styled(Paper)(() => ({
  background: 'rgba(255,255,255,0.8)',
  backdropFilter: 'blur(12px)',
  border: '1px solid rgba(226,232,240,0.8)',
  borderRadius: 16,
  overflow: 'hidden',
  boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
  transition: 'box-shadow 0.2s, border-color 0.2s',
  '&:hover': { boxShadow: '0 4px 12px rgba(0,0,0,0.06)' },
}));

const AccentBar = styled(Box)(() => ({
  position: 'absolute' as const,
  top: 0,
  left: 0,
  right: 0,
  height: 3,
  background: 'linear-gradient(90deg, #6366f1, #06b6d4)',
}));

const StagePill = styled(Box, { shouldForwardProp: (p) => p !== 'active' })<{ active?: boolean }>(({ active }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '10px 14px',
  borderRadius: 10,
  border: `1px solid ${active ? '#6366f1' : '#e2e8f0'}`,
  background: active ? 'linear-gradient(135deg, #eef2ff, #e0e7ff)' : '#fff',
  color: active ? '#4f46e5' : '#94a3b8',
  cursor: 'pointer',
  transition: 'all 0.2s',
  '&:hover': { borderColor: active ? '#6366f1' : '#cbd5e1', background: active ? 'linear-gradient(135deg, #e0e7ff, #c7d2fe)' : '#f8fafc' },
  '& svg': { fontSize: 16, color: active ? '#6366f1' : '#cbd5e1', transition: 'color 0.2s' },
}));

const MetricTile = styled(Box)(() => ({
  padding: '16px',
  borderRadius: 12,
  background: '#f8fafc',
  border: '1px solid #e2e8f0',
  textAlign: 'center' as const,
  transition: 'all 0.2s',
  '&:hover': { background: '#f1f5f9', borderColor: '#cbd5e1' },
}));

const TimelineItem = styled(Box, { shouldForwardProp: (p) => p !== 'color' })<{ color?: string }>(({ color }) => ({
  position: 'relative' as const,
  paddingLeft: 20,
  '&::before': {
    content: '""',
    position: 'absolute',
    left: 0,
    top: 6,
    width: 8,
    height: 8,
    borderRadius: '50%',
    background: color || '#94a3b8',
  },
  '&::after': {
    content: '""',
    position: 'absolute',
    left: 3,
    top: 18,
    bottom: -8,
    width: 2,
    background: '#e2e8f0',
  },
  '&:last-child::after': { display: 'none' },
}));

const TraceRow = styled(Box)(() => ({
  display: 'grid',
  gridTemplateColumns: '130px 150px 90px 1fr',
  gap: 10,
  alignItems: 'center',
  padding: '10px 14px',
  borderRadius: 10,
  border: '1px solid #e2e8f0',
  background: '#fff',
  cursor: 'pointer',
  transition: 'all 0.15s',
  '&:hover': { background: '#f8fafc', borderColor: '#cbd5e1' },
}));

const ConsolePre = styled(Box)(() => ({
  background: '#0f172a',
  color: '#94a3b8',
  borderRadius: 10,
  padding: '14px 16px',
  fontSize: 11,
  lineHeight: 1.8,
  fontFamily: '"JetBrains Mono", "Fira Code", ui-monospace, monospace',
  overflow: 'auto',
  whiteSpace: 'pre-wrap' as const,
  wordBreak: 'break-all' as const,
}));

/* ─── loader ─── */
function SectionLoader({ text }: { text: string }) {
  return (
    <Fade in timeout={500}>
      <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', py: 6, gap: 2 }}>
        <Box sx={{ position: 'relative', width: 44, height: 44 }}>
          <CircularProgress size={44} thickness={2.5} sx={{ color: '#e2e8f0', position: 'absolute' }} />
          <CircularProgress size={44} thickness={2.5} disableShrink sx={{ color: '#6366f1', animationDuration: '800ms', position: 'absolute' }} />
        </Box>
        <Typography variant="caption" sx={{ color: '#94a3b8', fontWeight: 500 }}>{text}</Typography>
      </Box>
    </Fade>
  );
}

/* ─── App ─── */
function App() {
  const [brief, setBrief] = useState(initialBrief);
  const [useAgentic, setUseAgentic] = useState(true);
  const [topology, setTopology] = useState<'one-to-one' | 'many-to-one' | 'one-to-many'>('one-to-many');
  const modeForTopology: Record<string, string> = { 'one-to-one': 'single', 'many-to-one': 'simulated-field', 'one-to-many': 'simulated-field' };
  const [result, setResult] = useState<any>();
  const [activeCorrelation, setActiveCorrelation] = useState<string>();
  const [delivery, setDelivery] = useState<any>();
  const [allTraces, setAllTraces] = useState<any[]>([]);
  const [selectedTrace, setSelectedTrace] = useState<any>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [live, setLive] = useState(false);
  const [deliveryLoading, setDeliveryLoading] = useState(false);
  const [history, setHistory] = useState<{ brief: string; budget: number; status: string; agentic_mode?: boolean; agentic_fallback?: boolean; winner?: string; cpm?: number; impressions?: number; revenue?: number; product?: string; time: string; timeline: any[] }[]>([]);
  const [expandedHistory, setExpandedHistory] = useState<number | null>(null);
  const [sellers, setSellers] = useState<SellerInfo[]>([]);
  const seenIds = useRef(new Set<string>());

  useEffect(() => {
    fetch(`${buyerApi}/sellers`)
      .then((r) => r.json())
      .then((data) => setSellers(data))
      .catch(() => setSellers([]));
  }, []);

  const activeStage = useMemo(() => delivery ? 6 : result?.media_buy ? 5 : result ? 4 : -1, [result, delivery]);
  const traces = useMemo(
    () => {
      const correlation = activeCorrelation || result?.correlation_id;
      const visible = correlation ? allTraces.filter((e) => e.correlation_id === correlation) : (busy ? allTraces : []);
      return visible.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    },
    [allTraces, activeCorrelation, result?.correlation_id, busy]
  );
  const engineTraces = useMemo(
    () => topology === 'one-to-one'
      ? traces.filter((trace) => ['Seller Found', 'Seller Connected', 'Bid Submitted', 'Seller Evaluation', 'Buyer Response', 'Final Outcome'].includes(trace.stage))
      : traces.filter((trace) => trace.service === 'Seller ADCP Agent'),
    [topology, traces]
  );

  useEffect(() => {
    const interval = setInterval(() => {
      fetch(`${buyerApi}/sellers`)
        .then((r) => r.json())
        .then((data) => setSellers(data))
        .catch(() => {});
    }, 5000);
    return () => clearInterval(interval);
  }, []);

  const sellerUrls = sellers.filter((s) => s.status === 'online').map((s) => s.url);
  const sellerUrlsKey = sellerUrls.join('|');

  useEffect(() => {
    const bases = [...new Set([buyerApi, ...sellerUrlsKey.split('|').filter(Boolean)])];
    const openSources = new Set<EventSource>();
    const updateLiveState = () => setLive(openSources.size > 0);
    const sources = bases.map((base) => {
      const source = new EventSource(`${base}/traces/stream`);
      source.onopen = () => {
        openSources.add(source);
        updateLiveState();
      };
      source.onerror = () => {
        openSources.delete(source);
        updateLiveState();
      };
      source.onmessage = (e) => {
        try {
          const p = JSON.parse(e.data);
          if (seenIds.current.has(p.trace_id)) return;
          seenIds.current.add(p.trace_id);
          setAllTraces((prev) => [...prev, p]);
        } catch { /* */ }
      };
      return source;
    });
    return () => {
      sources.forEach((source) => source.close());
      openSources.clear();
    };
  }, [sellerUrlsKey]);

  async function run() {
    const correlationId = 'corr_ui_' + Date.now().toString(36);
    const sessionId = 'session_ui_' + Date.now().toString(36);
    setBusy(true); setError(''); setResult(undefined); setDelivery(undefined); setDeliveryLoading(false); setAllTraces([]); seenIds.current.clear(); setActiveCorrelation(correlationId);
    try {
      // No client-side budget guess is sent as an override: the buyer agent
      // routes the raw brief through Ollama (the ad strategist step), which
      // produces a detailed structured request — budget, walkaway/target CPM,
      // viewability, impressions — falling back to brief text parsing only
      // when the LLM is unavailable. `detectedBudget` below is a preview only.
      const detectedBudget = budgetFromBrief(brief);
      const res = await fetch(`${buyerApi}/campaigns/run`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'campaign', brief, ...(detectedBudget ? { budget: detectedBudget } : {}), start_time: '2026-08-01T00:00:00Z', end_time: '2026-08-31T23:59:59Z', approval_required: false, agentic: useAgentic, topology, buyer_mode: modeForTopology[topology], correlation_id: correlationId, session_id: sessionId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Campaign failed');
      setResult(data);
      setHistory((prev) => [{
        brief: brief.slice(0, 120),
        budget: data.mandate?.budget ?? detectedBudget ?? 0,
        status: data.status,
        agentic_mode: data.agentic_mode,
        agentic_fallback: data.agentic_fallback,
        winner: data.selection?.winner?.seller_id || data.seller || data.media_buy?.media_buy_id?.slice(0, 8) || '—',
        cpm: data.selection?.winner ? (data.mandate?.target_cpm || data.mandate?.walkaway_cpm) : undefined,
        impressions: data.media_buy?.impressions || data.mandate?.impressions_needed,
        revenue: data.media_buy?.total_budget,
        product: data.seller,
        time: new Date().toLocaleTimeString(),
        timeline: data.timeline || [],
      }, ...prev].slice(0, 4));
      if (data.media_buy) {
        setDeliveryLoading(true);
        const d = await fetch(`${buyerApi}/campaigns/${data.media_buy.media_buy_id}/delivery`);
        setDelivery(await d.json());
        setDeliveryLoading(false);
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Failed'); }
    finally { setBusy(false); }
  }

  async function reset() {
    await Promise.allSettled([fetch(`${buyerApi}/reset`, { method: 'POST' }), ...sellerUrls.map((api) => fetch(`${api}/reset`, { method: 'POST' }))]);
    setResult(undefined); setDelivery(undefined); setDeliveryLoading(false); setAllTraces([]); seenIds.current.clear(); setSelectedTrace(undefined); setActiveCorrelation(undefined); setError('');
  }

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <Box sx={{ minHeight: '100vh', background: 'linear-gradient(180deg, #f1f5f9 0%, #f8fafc 300px)' }}>
        <Box sx={{ maxWidth: 1280, mx: 'auto', px: { xs: 2, md: 4 }, py: { xs: 3, md: 4 } }}>

          {/* ─── header ─── */}
          <Box sx={{ mb: 4, display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', gap: 2 }}>
            <Box>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 0.5 }}>
                <Box sx={{ width: 32, height: 32, borderRadius: '10px', background: 'linear-gradient(135deg, #6366f1, #06b6d4)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <BoltIcon sx={{ fontSize: 18, color: '#fff' }} />
                </Box>
                <Typography variant="overline" sx={{ color: '#6366f1', fontWeight: 800 }}>ADCP</Typography>
              </Box>
              <Typography variant="h5">AI Media Buying Control Room</Typography>
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Box sx={{ width: 8, height: 8, borderRadius: '50%', background: live ? '#10b981' : '#ef4444', boxShadow: live ? '0 0 8px rgba(16,185,129,0.5)' : '0 0 8px rgba(239,68,68,0.5)', animation: live ? 'pulse 2s infinite' : 'none' }} />
              <Typography variant="caption" sx={{ fontWeight: 500 }}>{live ? 'Live' : 'Offline'}</Typography>
            </Box>
          </Box>

          {/* ─── console + controls ─── */}
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 340px' }, gap: 2.5, mb: 2.5 }}>
            {/* Console */}
            <GlassCard sx={{ p: 0, position: 'relative' }}>
              <AccentBar />
              <Box sx={{ p: 3 }}>
                <Typography variant="subtitle1" sx={{ mb: 2, display: 'flex', alignItems: 'center', gap: 1 }}>
                  <PlayArrowIcon sx={{ fontSize: 18, color: '#6366f1' }} /> Console
                </Typography>
                <TextField
                  multiline rows={3} fullWidth size="small"
                  value={brief} onChange={(e) => setBrief(e.target.value)}
                  placeholder="Enter campaign brief..."
                  sx={{
                    mb: 0.5,
                    '& .MuiOutlinedInput-root': { borderRadius: '6px', fontSize: 12, fontFamily: 'inherit', background: '#f8fafc', '& fieldset': { borderColor: '#e2e8f0' }, '&:hover fieldset': { borderColor: '#cbd5e1' }, '&.Mui-focused fieldset': { borderColor: '#6366f1', borderWidth: 1 } },
                  }}
                />
                  <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1.5, mt: 1.5 }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
                    <ToggleButtonGroup
                      size="small" exclusive value={topology}
                      onChange={(_e, v) => v && setTopology(v)}
                      sx={{ '& .MuiToggleButton-root': { textTransform: 'none', fontSize: 10, fontWeight: 600, px: 1, py: 0.5, borderColor: '#e2e8f0', color: '#64748b', '&.Mui-selected': { color: '#4f46e5', background: '#eef2ff' } } }}
                    >
                      <ToggleButton value="one-to-one">1 Buyer → 1 Seller</ToggleButton>
                      <ToggleButton value="many-to-one">Multi Buyer → 1 Seller</ToggleButton>
                      <ToggleButton value="one-to-many">1 Buyer → Multi Sellers</ToggleButton>
                    </ToggleButtonGroup>
                    <FormGroup>
                      <FormControlLabel
                        control={<Switch size="small" checked={useAgentic} onChange={(e) => setUseAgentic(e.target.checked)} sx={{ '&.Mui-checked': { color: '#0284c7' }, '&.Mui-checked + .MuiSwitch-track': { background: '#7dd3fc' } }} />}
                        label={<Typography variant="caption" sx={{ fontWeight: useAgentic ? 700 : 400, color: useAgentic ? '#0284c7' : '#94a3b8' }}>Agentic</Typography>}
                      />
                    </FormGroup>
                  </Box>
                  {result && (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                      {result.topology && (
                        <Chip label={{ 'one-to-one': '1→1', 'many-to-one': 'M→1', 'one-to-many': '1→M' }[String(result.topology)] || String(result.topology)} size="small" sx={{ height: 18, fontSize: 8, fontWeight: 600, background: '#eef2ff', color: '#4f46e5', border: 'none' }} />
                      )}
                      {result.agentic_mode && (
                        <Chip
                          icon={<BoltIcon sx={{ fontSize: 12 }} />}
                          label="Agentic (LLM)"
                          size="small"
                          sx={{
                            height: 22, fontSize: 10, fontWeight: 700, border: 'none',
                            background: 'linear-gradient(135deg, #e0f2fe, #bae6fd)',
                            color: '#0284c7',
                            boxShadow: '0 0 8px rgba(2,132,199,0.2)',
                          }}
                        />
                      )}
                    </Box>
                  )}
                  <Box sx={{ display: 'flex', gap: 1 }}>
                    <Button variant="contained" size="small" startIcon={busy ? <CircularProgress size={14} color="inherit" /> : <PlayArrowIcon />} onClick={run} disabled={busy}
                      sx={{ borderRadius: 2, textTransform: 'none', fontWeight: 600, px: 2.5, background: 'linear-gradient(135deg, #6366f1, #4f46e5)', boxShadow: '0 2px 8px rgba(99,102,241,0.3)', '&:hover': { background: 'linear-gradient(135deg, #4f46e5, #4338ca)' } }}>
                      {busy ? 'Negotiating…' : 'Run Buy'}
                    </Button>
                    <Button variant="outlined" size="small" startIcon={<RefreshIcon />} onClick={reset} disabled={busy}
                      sx={{ borderRadius: 2, textTransform: 'none', fontWeight: 500, borderColor: '#e2e8f0', color: '#64748b', '&:hover': { borderColor: '#cbd5e1', background: '#f8fafc' } }}>
                      Reset
                    </Button>
                  </Box>
                </Box>
                {error && <Alert severity="error" sx={{ mt: 2, borderRadius: 2, fontSize: 12 }}>{error}</Alert>}
              </Box>
            </GlassCard>

            {/* Status Panel */}
            <GlassCard sx={{ p: 0, position: 'relative' }}>
              <AccentBar />
              <Box sx={{ p: 3 }}>
                <Typography variant="subtitle1" sx={{ mb: 2, display: 'flex', alignItems: 'center', gap: 1 }}>
                  <MonitorHeartIcon sx={{ fontSize: 18, color: '#06b6d4' }} /> System Status
                </Typography>
                <Stack spacing={1.5}>
                  {[
                    { label: 'Buyer Agent', port: ':4100', ok: true },
                    ...sellers.map((s) => ({
                      label: s.seller || new URL(s.url).hostname + ':' + new URL(s.url).port,
                      port: `:${new URL(s.url).port} · ${s.products ?? '?'} products`,
                      ok: s.status === 'online',
                    })),
                    { label: 'Trace Stream', port: live ? 'live' : 'connecting', ok: live },
                  ].map((s) => (
                    <Box key={s.label} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', py: 0.5 }}>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                        <Box sx={{ width: 7, height: 7, borderRadius: '50%', background: s.ok ? '#10b981' : '#ef4444', transition: 'background 0.3s' }} />
                        <Typography variant="caption" sx={{ fontWeight: 500 }}>{s.label}</Typography>
                      </Box>
                      <Chip label={s.port} size="small" sx={{ height: 20, fontSize: 10, fontWeight: 600, background: s.ok ? '#ecfdf5' : '#fef2f2', color: s.ok ? '#059669' : '#dc2626', border: 'none' }} />
                    </Box>
                  ))}
                </Stack>
                <Box sx={{ mt: 2, pt: 1.5, borderTop: '1px solid #e2e8f0' }}>
                  <Typography variant="caption" sx={{ color: '#94a3b8' }}>
                    5 SSPs · HTTP + SSE
                  </Typography>
                </Box>
              </Box>
            </GlassCard>
          </Box>

          {/* ─── pipeline ─── */}
          <GlassCard sx={{ p: 3, mb: 2.5, position: 'relative' }}>
            <AccentBar />
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
              <Typography variant="subtitle1" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <TimelineIcon sx={{ fontSize: 18, color: '#6366f1' }} /> Decision Pipeline
              </Typography>
              {busy && <CircularProgress size={16} sx={{ color: '#6366f1' }} />}
            </Box>
            {busy && <LinearProgress sx={{ mb: 2, borderRadius: 4, height: 3, background: '#e2e8f0', '& .MuiLinearProgress-bar': { background: 'linear-gradient(90deg, #6366f1, #06b6d4)', borderRadius: 4 } }} />}
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, 1fr)', md: 'repeat(5, 1fr)' }, gap: 1 }}>
              {stages.map((stage, i) => (
                <Tooltip key={stage} title={stage} arrow placement="top">
                  <StagePill active={i <= activeStage} onClick={() => setSelectedTrace(traces.find((t) => t.stage === stage))}>
                    {stageIcons[i]}
                    <Box>
                      <Typography sx={{ fontSize: 9, opacity: 0.5, lineHeight: 1, mb: 0.25 }}>0{i + 1}</Typography>
                      <Typography sx={{ fontSize: 11, fontWeight: i <= activeStage ? 700 : 500, lineHeight: 1.2 }}>{stage}</Typography>
                    </Box>
                  </StagePill>
                </Tooltip>
              ))}
            </Box>
            <Typography variant="caption" sx={{ mt: 2, display: 'block', color: '#94a3b8' }}>
              {traces.filter((t) => t.service === 'Seller ADCP Agent').map((t) => t.stage).join(' → ') || 'Waiting for SSP responses…'}
            </Typography>
          </GlassCard>

          {/* ─── three-column ─── */}
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr 1fr' }, gap: 2.5, mb: 2.5, alignItems: 'stretch' }}>

            {/* seller engine */}
            <GlassCard sx={{ display: 'flex', flexDirection: 'column', p: 0, position: 'relative' }}>
              <AccentBar />
              <Box sx={{ p: 2.5, pb: 1.5 }}>
                <Typography variant="subtitle1" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <MemoryIcon sx={{ fontSize: 18, color: '#8b5cf6' }} /> Decision Engine
                </Typography>
                <Typography variant="caption" sx={{ color: '#94a3b8' }}>Real-time decision log</Typography>
              </Box>
              <Box sx={{ flex: 1, px: 2.5, pb: 2.5 }}>
                {engineTraces.length === 0 ? (
                  <Box>
                    {busy ? (
                      <Box>
                        <ConsolePre sx={{ mb: 1 }}>⏳ Awaiting seller decisions...</ConsolePre>
                        <LinearProgress sx={{ borderRadius: 4, height: 2, '& .MuiLinearProgress-bar': { background: '#8b5cf6' } }} />
                      </Box>
                    ) : (
                      <ConsolePre>{'// run a campaign to see the engine log'}</ConsolePre>
                    )}
                  </Box>
                ) : (
                  <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                    {engineTraces.slice(-15).reverse().map((t) => {
                      const statusColor = t.status === 200 ? '#10b981' : t.status === 403 ? '#ef4444' : t.status === 409 ? '#f59e0b' : '#6366f1';
                      return (
                        <Box key={t.trace_id} sx={{
                          p: 1.5, borderRadius: 2, border: '1px solid #e2e8f0', background: '#fff',
                          cursor: 'pointer', transition: 'all 0.15s',
                          '&:hover': { borderColor: '#cbd5e1', background: '#f8fafc' },
                        }} onClick={() => setSelectedTrace(selectedTrace?.trace_id === t.trace_id ? undefined : t)}>
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
                            <Box sx={{ width: 7, height: 7, borderRadius: '50%', background: statusColor, flexShrink: 0 }} />
                            <Typography variant="caption" sx={{ fontWeight: 700, color: '#0f172a', fontSize: 10 }}>{t.stage}</Typography>
                            <Chip label={t.decision} size="small" sx={{ height: 16, fontSize: 8, fontWeight: 600, background: `${statusColor}15`, color: statusColor, border: 'none' }} />
                            <Chip label={t.rule_fired} size="small" sx={{ height: 16, fontSize: 8, fontFamily: 'monospace', background: '#f1f5f9', border: 'none', color: '#64748b' }} />
                            <Typography variant="caption" sx={{ fontSize: 9, color: '#94a3b8', ml: 'auto' }}>{t.latency_ms}ms</Typography>
                          </Box>
                          <Typography variant="caption" sx={{ fontSize: 10, color: '#64748b', lineHeight: 1.4, display: 'block' }}>{t.reason}</Typography>
                          {t.buyer && <Chip label={`buyer: ${t.buyer}`} size="small" sx={{ mt: 0.5, height: 16, fontSize: 8, background: '#f1f5f9', border: 'none', color: '#64748b' }} />}
                        </Box>
                      );
                    })}
                  </Box>
                )}
              </Box>
            </GlassCard>

            {/* timeline */}
            <GlassCard sx={{ display: 'flex', flexDirection: 'column', p: 0, position: 'relative' }}>
              <AccentBar />
              <Box sx={{ p: 2.5, pb: 1.5 }}>
                <Typography variant="subtitle1" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <SwapHorizIcon sx={{ fontSize: 18, color: '#06b6d4' }} /> SSP Evaluation
                </Typography>
                <Typography variant="caption" sx={{ color: '#94a3b8' }}>Every round, in order</Typography>
              </Box>
              <Box sx={{ flex: 1, px: 2.5, pb: 2.5 }}>
                {busy && !result ? (
                  <SectionLoader text="Evaluating SSPs..." />
                ) : result?.timeline?.length ? (
                  <Stack spacing={0}>
                    {result.timeline.map((item: any, idx: number) => {
                      const color = item.status === 'won' ? '#10b981' : item.status === 'rejected' ? '#ef4444' : item.status === 'walked_away' ? '#f59e0b' : '#6366f1';
                      return (
                        <TimelineItem key={item.buyer} color={color} sx={{ pb: idx < result.timeline.length - 1 ? 2 : 0 }}>
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.25 }}>
                            <Typography variant="caption" sx={{ fontWeight: 700, color: '#0f172a' }}>{item.buyer}</Typography>
                            <Chip label={item.status} size="small" sx={{ height: 18, fontSize: 9, fontWeight: 600, background: `${color}15`, color, border: 'none' }} />
                          </Box>
                          <Typography variant="caption" sx={{ color: '#64748b' }}>
                            {item.decision}{item.counter_cpm ? ` @ $${item.counter_cpm}` : ''}
                          </Typography>
                          <Typography variant="caption" sx={{ display: 'block', fontSize: 10, color: '#94a3b8', mt: 0.25 }}>
                            {item.reason}
                          </Typography>
                        </TimelineItem>
                      );
                    })}
                  </Stack>
                ) : (
                  <Box sx={{ py: 6, textAlign: 'center' }}>
                    <TimelineIcon sx={{ fontSize: 36, color: '#e2e8f0', mb: 1 }} />
                    <Typography variant="caption" sx={{ color: '#94a3b8' }}>Press Run Buy to start</Typography>
                  </Box>
                )}
              </Box>
            </GlassCard>

            {/* booking */}
            <GlassCard sx={{ display: 'flex', flexDirection: 'column', p: 0, position: 'relative' }}>
              <AccentBar />
              <Box sx={{ p: 2.5, pb: 1.5 }}>
                <Typography variant="subtitle1" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <ReceiptLongIcon sx={{ fontSize: 18, color: '#10b981' }} /> Booking
                </Typography>
                <Typography variant="caption" sx={{ color: '#94a3b8' }}>SSP booking & confirmation</Typography>
              </Box>
              <Box sx={{ flex: 1, px: 2.5, pb: 2.5 }}>
                {busy && !result ? (
                  <SectionLoader text="Processing booking..." />
                ) : result?.media_buy ? (
                  <Fade in timeout={500}>
                    <Box>
                      <Card variant="outlined" sx={{ borderRadius: 3, border: '1px solid #d1fae5', background: '#f0fdf4', mb: 2 }}>
                        <CardContent sx={{ py: 2, '&:last-child': { pb: 2 } }}>
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                            <Box sx={{ width: 36, height: 36, borderRadius: '50%', background: 'linear-gradient(135deg, #10b981, #059669)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <CheckCircleIcon sx={{ fontSize: 20, color: '#fff' }} />
                            </Box>
                            <Box>
                              <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>{result.selection?.winner?.seller_id || result.seller || '—'}</Typography>
                              <Typography variant="caption" sx={{ color: '#059669' }}>booked @ ${result.mandate?.target_cpm || '—'} CPM</Typography>
                              {result.seller && <Typography variant="caption" sx={{ display: 'block', color: '#64748b', fontSize: 10 }}>{result.seller}</Typography>}
                            </Box>
                            <Box sx={{ ml: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 0.5 }}>
                              {result.agentic_mode && (
                                <Chip
                                  icon={<BoltIcon sx={{ fontSize: 10 }} />}
                                  label="Agentic"
                                  size="small"
                                  sx={{ height: 18, fontSize: 9, fontWeight: 700, border: 'none',
                                    background: 'linear-gradient(135deg, #e0f2fe, #bae6fd)',
                                    color: '#0284c7',
                                  }}
                                />
                              )}
                              {result.iteration_count && (
                                <Typography variant="caption" sx={{ fontSize: 9, color: '#94a3b8' }}>{result.iteration_count} LLM rounds</Typography>
                              )}
                              {result.mandate && (
                                <Chip label={`walk-away $${result.mandate.walkaway_cpm}`} size="small" sx={{ height: 16, fontSize: 8, background: '#f1f5f9', border: 'none', color: '#64748b' }} />
                              )}
                            </Box>
                          </Box>
                        </CardContent>
                      </Card>

                      <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1.5, mb: 2 }}>
                        <MetricTile>
                          <Typography variant="caption" sx={{ color: '#94a3b8', fontSize: 10, textTransform: 'uppercase', letterSpacing: 0.5 }}>Budget</Typography>
                          <Typography variant="h6" sx={{ fontWeight: 800, color: '#6366f1', mt: 0.5 }}>
                            ${Number(result.mandate?.budget || 0).toLocaleString()}
                          </Typography>
                        </MetricTile>
                        <MetricTile>
                          <Typography variant="caption" sx={{ color: '#94a3b8', fontSize: 10, textTransform: 'uppercase', letterSpacing: 0.5 }}>Impressions</Typography>
                          <Typography variant="h6" sx={{ fontWeight: 800, color: '#0f172a', mt: 0.5 }}>
                            {Number(result.mandate?.impressions_needed || 0).toLocaleString()}
                          </Typography>
                        </MetricTile>
                      </Box>

                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                        <Chip label={result.media_buy.media_buy_id} size="small" sx={{ fontFamily: 'monospace', fontSize: 10, background: '#f1f5f9', border: 'none' }} />
                      </Box>
                    </Box>
                  </Fade>
                ) : result && !result.media_buy ? (
                  <Alert severity="warning" sx={{ borderRadius: 2, fontSize: 12 }}>
                    No booking — all SSP offers gated out. Try resetting inventory or adjusting the brief.
                  </Alert>
                ) : (
                  <Box sx={{ py: 6, textAlign: 'center' }}>
                    <ReceiptLongIcon sx={{ fontSize: 36, color: '#e2e8f0', mb: 1 }} />
                    <Typography variant="caption" sx={{ color: '#94a3b8' }}>Awaiting run</Typography>
                  </Box>
                )}
              </Box>
            </GlassCard>
          </Box>

          {/* ─── auction rounds ─── */}
          {result?.auction?.length ? (
            <GlassCard sx={{ p: 3, mb: 2.5, position: 'relative' }}>
              <AccentBar />
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
                <Typography variant="subtitle1" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <GavelIcon sx={{ fontSize: 18, color: '#8b5cf6' }} /> Auction Rounds
                </Typography>
                <Typography variant="caption" sx={{ color: '#94a3b8' }}>
                  {result.topology === 'many-to-one' ? 'Multiple buyers compete in one auction at the top seller' : 'Multiple buyers compete in one open auction'} · max publisher revenue wins
                </Typography>
              </Box>
              <Stack spacing={2}>
                {result.auction.map((round: any, i: number) => {
                  const winner = round.winner?.buyer;
                  return (
                    <Box key={i}>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1, flexWrap: 'wrap' }}>
                        <Chip label={`Round ${i + 1}`} size="small" sx={{ height: 20, fontSize: 10, fontWeight: 700, background: '#ede9fe', color: '#7c3aed', border: 'none' }} />
                        <Typography variant="caption" sx={{ fontWeight: 700, color: '#0f172a' }}>{round.seller}</Typography>
                        <Typography variant="caption" sx={{ color: '#94a3b8', fontFamily: 'monospace', fontSize: 10 }}>{round.product_id}</Typography>
                        <Chip label={round.status} size="small" sx={{ height: 16, fontSize: 9, fontWeight: 600, background: round.status === 'completed' ? '#d1fae5' : '#fee2e2', color: round.status === 'completed' ? '#059669' : '#dc2626', border: 'none' }} />
                        {round.auction_id && <Chip label={round.auction_id} size="small" sx={{ height: 16, fontSize: 9, fontFamily: 'monospace', background: '#f1f5f9', border: 'none', color: '#64748b' }} />}
                        {winner && <Chip label={`winner: ${winner}`} size="small" sx={{ height: 16, fontSize: 9, fontWeight: 600, background: '#ecfdf5', color: '#059669', border: 'none', ml: 'auto' }} />}
                      </Box>
                      <Box sx={{ borderRadius: 2, border: '1px solid #e2e8f0', overflow: 'hidden' }}>
                        {(round.bids || []).map((bid: any) => {
                          const decision = (round.decisions || []).find((d: any) => d.buyer === bid.buyer);
                          const status = decision?.status || (bid.buyer === winner ? 'won' : 'pending');
                          const color = status === 'won' ? '#10b981' : status === 'lost' ? '#6366f1' : status === 'rejected' ? '#ef4444' : status === 'walked_away' ? '#f59e0b' : '#94a3b8';
                          return (
                            <Box key={bid.buyer} sx={{
                              display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1.4fr 1fr 1fr 1fr 110px' }, gap: 1, alignItems: 'center', px: 1.5, py: 1,
                              borderBottom: '1px solid #e2e8f0', '&:last-child': { borderBottom: 'none' }, background: status === 'won' ? '#f0fdf4' : '#fff',
                            }}>
                              <Typography variant="caption" sx={{ fontWeight: 700, color: '#0f172a' }}>{bid.buyer}</Typography>
                              <Typography variant="caption" sx={{ color: '#64748b' }}>{bid.category}</Typography>
                              <Typography variant="caption" sx={{ color: '#64748b' }}>${bid.cpm} CPM</Typography>
                              <Typography variant="caption" sx={{ color: '#64748b' }}>{Number(bid.impressions).toLocaleString()} imp</Typography>
                              <Chip label={status} size="small" sx={{ height: 18, fontSize: 9, fontWeight: 600, background: `${color}15`, color, border: 'none', justifySelf: 'start' }} />
                            </Box>
                          );
                        })}
                      </Box>
                    </Box>
                  );
                })}
              </Stack>
            </GlassCard>
          ) : null}

          {/* ─── buy-side seller comparison (one-to-many) ─── */}
          {result?.topology === 'one-to-many' && result?.selection?.ranking?.length ? (
            <GlassCard sx={{ p: 3, mb: 2.5, position: 'relative' }}>
              <AccentBar />
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
                <Typography variant="subtitle1" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <SwapHorizIcon sx={{ fontSize: 18, color: '#06b6d4' }} /> Seller Comparison
                </Typography>
                <Typography variant="caption" sx={{ color: '#94a3b8' }}>
                  {result.selection.ranking.length} SSPs compared · fit-weighted · booked {result.seller || '—'} directly via create_media_buy
                </Typography>
              </Box>
              <Box sx={{ borderRadius: 2, border: '1px solid #e2e8f0', overflow: 'hidden' }}>
                {result.selection.ranking.map((r: any) => {
                  const isWinner = r.seller_id === result.selection?.winner?.seller_id;
                  return (
                    <Box key={r.seller_id} sx={{
                      display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1.4fr 1fr 1fr 1.6fr 80px' }, gap: 1, alignItems: 'center', px: 1.5, py: 1,
                      borderBottom: '1px solid #e2e8f0', '&:last-child': { borderBottom: 'none' }, background: isWinner ? '#f0fdf4' : '#fff',
                    }}>
                      <Typography variant="caption" sx={{ fontWeight: 700, color: '#0f172a' }}>{r.seller_id}</Typography>
                      <Typography variant="caption" sx={{ color: '#64748b' }}>${r.cpm} CPM</Typography>
                      <Typography variant="caption" sx={{ color: '#0f172a', fontWeight: 600 }}>fit {Number(r.fit).toFixed(2)}</Typography>
                      <Typography variant="caption" sx={{ color: '#64748b', fontSize: 10, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {r.breakdown && `price ${r.breakdown.price.toFixed(2)} · reach ${r.breakdown.reach.toFixed(2)} · quality ${r.breakdown.quality.toFixed(2)} · terms ${r.breakdown.terms.toFixed(2)}`}
                      </Typography>
                      <Chip label={isWinner ? 'won' : 'lost'} size="small" sx={{ height: 18, fontSize: 9, fontWeight: 600, background: isWinner ? '#d1fae5' : '#e0e7ff', color: isWinner ? '#059669' : '#4f46e5', border: 'none', justifySelf: 'start' }} />
                    </Box>
                  );
                })}
              </Box>
            </GlassCard>
          ) : null}

          {/* ─── delivery ─── */}
          <GlassCard sx={{ p: 3, mb: 2.5, position: 'relative' }}>
            <AccentBar />
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2.5 }}>
              <Typography variant="subtitle1" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <TrendingUpIcon sx={{ fontSize: 18, color: '#10b981' }} /> Delivery Metrics
              </Typography>
              <Typography variant="caption" sx={{ color: '#94a3b8' }}>Simulated telemetry</Typography>
            </Box>
            {deliveryLoading ? (
              <SectionLoader text="Fetching delivery data..." />
            ) : delivery ? (
              <Fade in timeout={500}>
                <Box>
                  <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(3, 1fr)', md: 'repeat(7, 1fr)' }, gap: 1.5, mb: 2 }}>
                    {['spend', 'impressions', 'ctr', 'viewability', 'completion', 'leakage', 'pacing'].map((key) => {
                      const val = delivery.packages[0][key];
                      const isHighlight = ['ctr', 'viewability', 'completion'].includes(key);
                      return (
                        <MetricTile key={key} sx={{ position: 'relative', overflow: 'hidden' }}>
                          {isHighlight && <Box sx={{ position: 'absolute', top: 0, left: 0, right: 0, height: 2, background: 'linear-gradient(90deg, #6366f1, #06b6d4)' }} />}
                          <Typography variant="caption" sx={{ color: '#94a3b8', fontSize: 10, textTransform: 'uppercase', letterSpacing: 0.5 }}>{key}</Typography>
                          <Typography variant="h6" sx={{ fontWeight: 800, color: isHighlight ? '#6366f1' : '#0f172a', mt: 0.5, fontSize: { xs: 16, md: 18 } }}>
                            {String(val)}
                          </Typography>
                        </MetricTile>
                      );
                    })}
                  </Box>
                  <Box sx={{ background: '#f8fafc', borderRadius: 2, px: 2, py: 1.5, border: '1px solid #e2e8f0' }}>
                    <Typography variant="caption" sx={{ color: '#64748b', fontSize: 11 }}>
                      {delivery.packages[0].daily.map((day: any) => (
                        <Box key={day.date} component="span" sx={{ mr: 1.5 }}>
                          <Box component="span" sx={{ fontWeight: 600, color: '#0f172a' }}>{day.date}</Box>
                          {' → '}
                          <Box component="span" sx={{ fontWeight: 600, color: '#6366f1' }}>{day.pacing}%</Box>
                        </Box>
                      ))}
                    </Typography>
                  </Box>
                </Box>
              </Fade>
            ) : busy ? (
              <SectionLoader text="Waiting for delivery data..." />
            ) : (
              <Box sx={{ py: 6, textAlign: 'center' }}>
                <TrendingUpIcon sx={{ fontSize: 40, color: '#e2e8f0', mb: 1 }} />
                <Typography variant="caption" sx={{ color: '#94a3b8' }}>Run a campaign to see delivery metrics</Typography>
              </Box>
            )}
          </GlassCard>

          {/* ─── trace ─── */}
          <GlassCard sx={{ p: 3, position: 'relative' }}>
            <AccentBar />
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
              <Typography variant="subtitle1" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <BoltIcon sx={{ fontSize: 18, color: '#f59e0b' }} /> Protocol Trace
              </Typography>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Box sx={{ width: 7, height: 7, borderRadius: '50%', background: live ? '#10b981' : '#ef4444', boxShadow: live ? '0 0 6px rgba(16,185,129,0.5)' : 'none' }} />
                <Typography variant="caption" sx={{ fontWeight: 500 }}>{live ? 'Streaming' : 'Reconnecting…'}</Typography>
              </Box>
            </Box>
            {traces.length ? (
              <Stack spacing={1} sx={{ maxHeight: 440, overflow: 'auto', pr: 0.5 }}>
                {traces.map((event) => (
                  <TraceRow key={event.trace_id} onClick={() => setSelectedTrace(selectedTrace?.trace_id === event.trace_id ? undefined : event)}>
                    <Typography variant="caption" sx={{ fontWeight: 700, color: '#0f172a' }}>{event.stage}</Typography>
                    <Typography variant="caption" sx={{ color: '#64748b' }}>{event.service}</Typography>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                      <Chip label={event.status} size="small" sx={{ height: 18, fontSize: 9, fontWeight: 600, background: event.status === 200 ? '#ecfdf5' : '#fef2f2', color: event.status === 200 ? '#059669' : '#dc2626', border: 'none' }} />
                      <Typography variant="caption" sx={{ color: '#94a3b8', fontSize: 10 }}>{event.latency_ms}ms</Typography>
                    </Box>
                    <Typography variant="caption" sx={{ fontSize: 10, color: '#94a3b8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {event.decision}: {event.reason}
                    </Typography>
                  </TraceRow>
                ))}
              </Stack>
            ) : (
              <Box>
                {busy ? (
                  <Box>
                    <ConsolePre sx={{ mb: 1 }}>⏳ Traces will appear here...</ConsolePre>
                    <LinearProgress sx={{ borderRadius: 4, height: 2, '& .MuiLinearProgress-bar': { background: '#f59e0b' } }} />
                  </Box>
                ) : (
                  <ConsolePre>{'// idle — traces appear once a campaign runs'}</ConsolePre>
                )}
              </Box>
            )}

            <Collapse in={!!selectedTrace}>
              {selectedTrace && (
                <Card variant="outlined" sx={{ mt: 2, borderRadius: 3, border: '1px solid #e2e8f0' }}>
                  <CardContent sx={{ p: 2.5, '&:last-child': { pb: 2.5 } }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
                      <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>{selectedTrace.stage}</Typography>
                      <Chip label={selectedTrace.trace_id} size="small" sx={{ fontFamily: 'monospace', fontSize: 9, background: '#f1f5f9', border: 'none' }} />
                    </Box>
                    <Typography variant="caption" sx={{ color: '#64748b', display: 'block', mb: 2 }}>
                      {selectedTrace.decision} · {selectedTrace.rule_fired} · {selectedTrace.reason}
                    </Typography>
                    <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1.5 }}>
                      <ConsolePre sx={{ maxHeight: 280 }}>
                        <Box component="span" sx={{ color: '#8b5cf6', fontWeight: 600 }}>REQUEST</Box>{'\n'}
                        {JSON.stringify(selectedTrace.request, null, 2)}
                      </ConsolePre>
                      <ConsolePre sx={{ maxHeight: 280 }}>
                        <Box component="span" sx={{ color: '#06b6d4', fontWeight: 600 }}>RESPONSE</Box>{'\n'}
                        {JSON.stringify(selectedTrace.response, null, 2)}
                      </ConsolePre>
                    </Box>
                  </CardContent>
                </Card>
              )}
            </Collapse>
          </GlassCard>

          {/* ─── history ─── */}
          {history.length > 0 && (
            <GlassCard sx={{ p: 3, mt: 2.5, position: 'relative' }}>
              <AccentBar />
              <Typography variant="subtitle1" sx={{ mb: 1.5, display: 'flex', alignItems: 'center', gap: 1 }}>
                <ReceiptLongIcon sx={{ fontSize: 18, color: '#64748b' }} /> Recent Runs
              </Typography>
              <Stack spacing={1.5}>
                {history.map((h, i) => {
                  const expanded = expandedHistory === i;
                  return (
                    <Box key={i} onClick={() => setExpandedHistory(expanded ? null : i)} sx={{ py: 1.5, px: 2, borderRadius: 2, border: '1px solid #e2e8f0', background: h.status === 'accepted' ? '#f0fdf4' : '#fef2f2', cursor: 'pointer', transition: 'all 0.15s', '&:hover': { borderColor: '#cbd5e1' } }}>
                      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, flex: 1 }}>
                          <Chip label={h.status} size="small" sx={{ height: 18, fontSize: 9, fontWeight: 600, background: h.status === 'accepted' ? '#d1fae5' : '#fee2e2', color: h.status === 'accepted' ? '#059669' : '#dc2626', border: 'none', flexShrink: 0 }} />
                          <Typography variant="caption" sx={{ fontWeight: 600, color: '#0f172a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h.brief}</Typography>
                        </Box>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexShrink: 0 }}>
                          {h.product && <Chip label={h.product} size="small" sx={{ height: 18, fontSize: 9, background: '#f1f5f9', border: 'none', fontFamily: 'monospace' }} />}
                          {h.agentic_mode && (
                            <Chip label="Agentic" size="small" sx={{ height: 16, fontSize: 8, fontWeight: 600, border: 'none', background: '#e0f2fe', color: '#0284c7' }} />
                          )}
                          <Typography variant="caption" sx={{ fontSize: 10, color: '#64748b' }}>${h.budget.toLocaleString()}</Typography>
                          {h.winner && <Typography variant="caption" sx={{ fontSize: 10, color: '#059669', fontWeight: 600 }}>{h.winner}</Typography>}
                          <Typography variant="caption" sx={{ fontSize: 10, color: '#94a3b8' }}>{h.time}</Typography>
                        </Box>
                      </Box>
                      <Collapse in={expanded}>
                        <Box sx={{ mt: 1.5, pt: 1.5, borderTop: '1px solid #e2e8f0' }}>
                          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(4, 1fr)' }, gap: 1, mb: 1.5 }}>
                            <MetricTile>
                              <Typography variant="caption" sx={{ color: '#94a3b8', fontSize: 10, textTransform: 'uppercase' }}>CPM</Typography>
                              <Typography variant="subtitle2" sx={{ fontWeight: 700, color: '#6366f1' }}>${h.cpm ?? '—'}</Typography>
                            </MetricTile>
                            <MetricTile>
                              <Typography variant="caption" sx={{ color: '#94a3b8', fontSize: 10, textTransform: 'uppercase' }}>Impressions</Typography>
                              <Typography variant="subtitle2" sx={{ fontWeight: 700, color: '#0f172a' }}>{h.impressions?.toLocaleString() ?? '—'}</Typography>
                            </MetricTile>
                            <MetricTile>
                              <Typography variant="caption" sx={{ color: '#94a3b8', fontSize: 10, textTransform: 'uppercase' }}>Revenue</Typography>
                              <Typography variant="subtitle2" sx={{ fontWeight: 700, color: '#10b981' }}>${h.revenue?.toLocaleString() ?? '—'}</Typography>
                            </MetricTile>
                            <MetricTile>
                              <Typography variant="caption" sx={{ color: '#94a3b8', fontSize: 10, textTransform: 'uppercase' }}>Product</Typography>
                              <Typography variant="subtitle2" sx={{ fontWeight: 700, color: '#0f172a', fontSize: 12 }}>{h.product ?? '—'}</Typography>
                            </MetricTile>
                          </Box>
                          {h.timeline.length > 0 && (
                            <Box>
                              <Typography variant="caption" sx={{ fontWeight: 600, color: '#64748b', display: 'block', mb: 0.5 }}>SSP Evaluation</Typography>
                              <Stack spacing={0.5}>
                                {h.timeline.map((t: any) => (
                                  <Box key={t.buyer} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                    <Chip label={t.status} size="small" sx={{ height: 16, fontSize: 8, fontWeight: 600, minWidth: 70, background: t.status === 'won' ? '#d1fae5' : t.status === 'rejected' ? '#fee2e2' : t.status === 'walked_away' ? '#fef3c7' : '#e0e7ff', color: t.status === 'won' ? '#059669' : t.status === 'rejected' ? '#dc2626' : t.status === 'walked_away' ? '#d97706' : '#4f46e5', border: 'none' }} />
                                    <Typography variant="caption" sx={{ fontSize: 10, fontWeight: 600, color: '#0f172a', minWidth: 100 }}>{t.buyer}</Typography>
                                    <Typography variant="caption" sx={{ fontSize: 10, color: '#64748b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.reason}</Typography>
                                  </Box>
                                ))}
                              </Stack>
                            </Box>
                          )}
                        </Box>
                      </Collapse>
                    </Box>
                  );
                })}
              </Stack>
            </GlassCard>
          )}

        </Box>
      </Box>

      <style>{`
        @keyframes pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.4; }
        }
        ::-webkit-scrollbar { width: 6px; height: 6px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 3px; }
        ::-webkit-scrollbar-thumb:hover { background: #94a3b8; }
      `}</style>
    </ThemeProvider>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
