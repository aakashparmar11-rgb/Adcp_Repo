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
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import FormControlLabel from '@mui/material/FormControlLabel';
import Collapse from '@mui/material/Collapse';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import Fade from '@mui/material/Fade';
import Tooltip from '@mui/material/Tooltip';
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

const buyerApi = 'http://localhost:4000';

type SellerInfo = { url: string; products?: number; seller?: string; status: string };
const stages = ['Discovery', 'get_products', 'Evaluation', 'Guardrail', 'Re-bid', 'Commit + Audit', 'Delivery'];
const stageIcons = [<SearchIcon />, <MemoryIcon />, <GavelIcon />, <SecurityIcon />, <SwapHorizIcon />, <HandshakeIcon />, <LocalShippingIcon />];
const initialBrief = 'Launch a premium running-shoe campaign for active, affluent adults aged 25–44 in major US markets. Prioritize Sports CTV and premium mid-roll video around live sports environments. The objective is awareness and strong video completion. Budget is $30,000 for August 2026.';

/* ─── styled primitives ─── */
const GlassCard = styled(Paper)(() => ({
  background: 'rgba(255,255,255,0.8)',
  backdropFilter: 'blur(12px)',
  border: '1px solid rgba(226,232,240,0.8)',
  borderRadius: 16,
  boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
  transition: 'box-shadow 0.2s, border-color 0.2s',
  '&:hover': { boxShadow: '0 4px 12px rgba(0,0,0,0.06)' },
}));

const AccentClip = styled(Box)(() => ({
  position: 'absolute' as const,
  top: 0,
  left: 0,
  right: 0,
  height: 3,
  borderRadius: '16px 16px 0 0',
  overflow: 'hidden',
}));

const AccentBar = styled(Box)(() => ({
  position: 'absolute' as const,
  top: 0,
  left: 0,
  right: 0,
  height: 3,
  borderRadius: '16px 16px 0 0',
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
  const [mode, setMode] = useState<'single' | 'multi'>('multi');
  const [result, setResult] = useState<any>();
  const [delivery, setDelivery] = useState<any>();
  const [allTraces, setAllTraces] = useState<any[]>([]);
  const [selectedTrace, setSelectedTrace] = useState<any>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [live, setLive] = useState(false);
  const [deliveryLoading, setDeliveryLoading] = useState(false);
  const [history, setHistory] = useState<{ brief: string; budget: number; status: string; winner?: string; cpm?: number; impressions?: number; revenue?: number; product?: string; time: string; timeline: any[] }[]>([]);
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
    () => (result?.correlation_id ? allTraces.filter((e) => e.correlation_id === result.correlation_id) : []).sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)),
    [allTraces, result?.correlation_id]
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

  useEffect(() => {
    const bases = [buyerApi, ...sellerUrls];
    const sources = bases.map((base) => new EventSource(`${base}/traces/stream`));
    sources.forEach((s) => {
      s.onopen = () => setLive(true);
      s.onerror = () => setLive(false);
      s.onmessage = (e) => {
        try {
          const p = JSON.parse(e.data);
          if (seenIds.current.has(p.trace_id)) return;
          seenIds.current.add(p.trace_id);
          setAllTraces((prev) => [...prev, p]);
        } catch { /* */ }
      };
    });
    return () => sources.forEach((s) => s.close());
  }, [sellerUrls]);

  async function run() {
    setBusy(true); setError(''); setResult(undefined); setDelivery(undefined); setDeliveryLoading(false);
    try {
      const res = await fetch(`${buyerApi}/campaigns/run`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'campaign', brief, budget: 30000, start_time: '2026-08-01T00:00:00Z', end_time: '2026-08-31T23:59:59Z', approval_required: false, auction_mode: mode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Campaign failed');
      setResult(data);
      setHistory((prev) => [{
        brief: brief.slice(0, 120),
        budget: 30000,
        status: data.status,
        winner: data.winner?.buyer,
        cpm: data.winner?.cpm,
        impressions: data.winner?.impressions,
        revenue: data.winner?.revenue,
        product: data.selected?.product_id,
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
    await Promise.all([fetch(`${buyerApi}/reset`, { method: 'POST' }), ...sellerUrls.map((api) => fetch(`${api}/reset`, { method: 'POST' }))]);
    setResult(undefined); setDelivery(undefined); setDeliveryLoading(false); setAllTraces([]); seenIds.current.clear(); setSelectedTrace(undefined); setError('');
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
            {/* Buyer Console */}
            <GlassCard sx={{ p: 0, position: 'relative' }}>
              <AccentClip><AccentBar /></AccentClip>
              <Box sx={{ p: 3 }}>
                <Typography variant="subtitle1" sx={{ mb: 2, display: 'flex', alignItems: 'center', gap: 1 }}>
                  <PlayArrowIcon sx={{ fontSize: 18, color: '#6366f1' }} /> Buyer Console
                </Typography>
                <TextField
                  multiline rows={3} fullWidth size="small"
                  value={brief} onChange={(e) => setBrief(e.target.value)}
                  placeholder="Enter campaign brief..."
                  sx={{
                    mb: 2,
                    '& .MuiOutlinedInput-root': { borderRadius: '6px', fontSize: 12, fontFamily: 'inherit', background: '#f8fafc', '& fieldset': { borderColor: '#e2e8f0' }, '&:hover fieldset': { borderColor: '#cbd5e1' }, '&.Mui-focused fieldset': { borderColor: '#6366f1', borderWidth: 1 } },
                  }}
                />
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1.5 }}>
                  <RadioGroup row value={mode} onChange={(e) => setMode(e.target.value as any)}>
                    <FormControlLabel value="single" control={<Radio size="small" sx={{ '&.Mui-checked': { color: '#6366f1' } }} />} label={<Typography variant="caption">Single</Typography>} />
                    <FormControlLabel value="multi" control={<Radio size="small" sx={{ '&.Mui-checked': { color: '#6366f1' } }} />} label={<Typography variant="caption">Multi-Buyer</Typography>} />
                  </RadioGroup>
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
              <AccentClip><AccentBar /></AccentClip>
              <Box sx={{ p: 3 }}>
                <Typography variant="subtitle1" sx={{ mb: 2, display: 'flex', alignItems: 'center', gap: 1 }}>
                  <MonitorHeartIcon sx={{ fontSize: 18, color: '#06b6d4' }} /> System Status
                </Typography>
                <Stack spacing={1.5}>
                  {[
                    { label: 'Buyer Agent', port: ':4000', ok: true },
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
                    {mode === 'single' ? 'Single buyer' : 'Multi-buyer auction'} · HTTP + SSE
                  </Typography>
                </Box>
              </Box>
            </GlassCard>
          </Box>

          {/* ─── pipeline ─── */}
          <GlassCard sx={{ p: 3, mb: 2.5, position: 'relative' }}>
            <AccentClip><AccentBar /></AccentClip>
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
              <Typography variant="subtitle1" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <TimelineIcon sx={{ fontSize: 18, color: '#6366f1' }} /> Decision Pipeline
              </Typography>
              {busy && <CircularProgress size={16} sx={{ color: '#6366f1' }} />}
            </Box>
            {busy && <LinearProgress sx={{ mb: 2, borderRadius: 4, height: 3, background: '#e2e8f0', '& .MuiLinearProgress-bar': { background: 'linear-gradient(90deg, #6366f1, #06b6d4)', borderRadius: 4 } }} />}
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, 1fr)', md: 'repeat(7, 1fr)' }, gap: 1 }}>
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
              {traces.filter((t) => t.service === 'Seller ADCP Agent').map((t) => t.stage).join(' → ') || 'Waiting for negotiation…'}
            </Typography>
          </GlassCard>

          {/* ─── three-column ─── */}
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr 1fr' }, gap: 2.5, mb: 2.5, alignItems: 'stretch' }}>

            {/* seller engine */}
            <GlassCard sx={{ display: 'flex', flexDirection: 'column', p: 0, position: 'relative' }}>
              <AccentClip><AccentBar /></AccentClip>
              <Box sx={{ p: 2.5, pb: 1.5 }}>
                <Typography variant="subtitle1" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <MemoryIcon sx={{ fontSize: 18, color: '#8b5cf6' }} /> Seller Engine
                </Typography>
                <Typography variant="caption" sx={{ color: '#94a3b8' }}>Real-time decision log</Typography>
              </Box>
              <Box sx={{ flex: 1, px: 2.5, pb: 2.5 }}>
                {traces.filter((t) => t.service === 'Seller ADCP Agent').length === 0 ? (
                  <Box>
                    {busy ? (
                      <Box>
                        <ConsolePre sx={{ mb: 1 }}>⏳ Awaiting seller decisions...</ConsolePre>
                        <LinearProgress sx={{ borderRadius: 4, height: 2, '& .MuiLinearProgress-bar': { background: '#8b5cf6' } }} />
                      </Box>
                    ) : (
                      <ConsolePre>{'// run an auction to see the engine log'}</ConsolePre>
                    )}
                  </Box>
                ) : (
                  <ConsolePre>
                    {traces.filter((t) => t.service === 'Seller ADCP Agent').slice(-10).map((t) => (
                      <Box key={t.trace_id} component="span">
                        <Box component="span" sx={{ color: '#8b5cf6', fontWeight: 600 }}>{t.stage}</Box>{' '}
                        <Box component="span" sx={{ color: '#f59e0b' }}>{t.decision}</Box>{' — '}
                        <Box component="span" sx={{ color: '#64748b' }}>{t.reason}</Box>{'\n'}
                      </Box>
                    ))}
                  </ConsolePre>
                )}
              </Box>
            </GlassCard>

            {/* timeline */}
            <GlassCard sx={{ display: 'flex', flexDirection: 'column', p: 0, position: 'relative' }}>
              <AccentClip><AccentBar /></AccentClip>
              <Box sx={{ p: 2.5, pb: 1.5 }}>
                <Typography variant="subtitle1" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <SwapHorizIcon sx={{ fontSize: 18, color: '#06b6d4' }} /> Negotiation Timeline
                </Typography>
                <Typography variant="caption" sx={{ color: '#94a3b8' }}>Every round, in order</Typography>
              </Box>
              <Box sx={{ flex: 1, px: 2.5, pb: 2.5 }}>
                {busy && !result ? (
                  <SectionLoader text="Negotiating bids..." />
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
              <AccentClip><AccentBar /></AccentClip>
              <Box sx={{ p: 2.5, pb: 1.5 }}>
                <Typography variant="subtitle1" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <ReceiptLongIcon sx={{ fontSize: 18, color: '#10b981' }} /> Booking
                </Typography>
                <Typography variant="caption" sx={{ color: '#94a3b8' }}>Auction result & confirmation</Typography>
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
                              <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>{result.winner?.buyer}</Typography>
                              <Typography variant="caption" sx={{ color: '#059669' }}>won @ ${result.winner?.cpm} CPM</Typography>
                              {result.seller && <Typography variant="caption" sx={{ display: 'block', color: '#64748b', fontSize: 10 }}>from {result.seller}</Typography>}
                            </Box>
                          </Box>
                        </CardContent>
                      </Card>

                      <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1.5, mb: 2 }}>
                        <MetricTile>
                          <Typography variant="caption" sx={{ color: '#94a3b8', fontSize: 10, textTransform: 'uppercase', letterSpacing: 0.5 }}>Revenue</Typography>
                          <Typography variant="h6" sx={{ fontWeight: 800, color: '#6366f1', mt: 0.5 }}>
                            ${Number(result.winner?.revenue || 0).toLocaleString()}
                          </Typography>
                        </MetricTile>
                        <MetricTile>
                          <Typography variant="caption" sx={{ color: '#94a3b8', fontSize: 10, textTransform: 'uppercase', letterSpacing: 0.5 }}>Impressions</Typography>
                          <Typography variant="h6" sx={{ fontWeight: 800, color: '#0f172a', mt: 0.5 }}>
                            {Number(result.winner?.impressions || 0).toLocaleString()}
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
                    Auction rejected — all bids walked away or were blocked. Try resetting inventory or adjusting the brief.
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

          {/* ─── delivery ─── */}
          <GlassCard sx={{ p: 3, mb: 2.5, position: 'relative' }}>
            <AccentClip><AccentBar /></AccentClip>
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
            <AccentClip><AccentBar /></AccentClip>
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
              <AccentClip><AccentBar /></AccentClip>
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
                              <Typography variant="caption" sx={{ fontWeight: 600, color: '#64748b', display: 'block', mb: 0.5 }}>Evaluation</Typography>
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
