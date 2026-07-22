import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

const api = 'http://localhost:4000';

function App() {
  const [brief, setBrief] = useState(
    'Launch premium running shoes for affluent sports fans aged 25-44. Prioritize CTV video around live sports and highlights, high viewability, strong completion rate, and US metro reach.',
  );
  const [result, setResult] = useState<any>();
  const [delivery, setDelivery] = useState<any>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run() {
    setBusy(true);
    setError('');
    setResult(undefined);
    setDelivery(undefined);

    try {
      const response = await fetch(`${api}/campaigns/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'summer-launch',
          brief,
          budget: 30000,
          start_time: '2026-08-01T00:00:00Z',
          end_time: '2026-08-31T23:59:59Z',
          approval_required: false,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Campaign failed');
      setResult(data);

      if (data.media_buy) {
        const deliveryResponse = await fetch(`${api}/campaigns/${data.media_buy.media_buy_id}/delivery`);
        setDelivery(await deliveryResponse.json());
      }
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : 'Campaign failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <header>
        <span>ADCP</span>
        <h1>AI Media Buying Control Room</h1>
        <i>Local LLM Buyer Agent {'->'} Seller ADCP Agent</i>
      </header>

      <section className="grid">
        <article>
          <h2>Buyer Console</h2>
          <label>Campaign brief</label>
          <textarea value={brief} onChange={(event) => setBrief(event.target.value)} />
          <button onClick={run} disabled={busy}>
            {busy ? 'Asking local LLM...' : 'Run AI-to-AI Buy'}
          </button>
          <p>Ollama plan {'->'} ADCP discovery {'->'} ranking {'->'} floor negotiation {'->'} booking {'->'} delivery</p>
          {error && <p className="error">{error}</p>}
        </article>

        <article>
          <h2>System Health</h2>
          <p>Buyer Agent :4000</p>
          <p>Seller ADCP :4001</p>
          <p>Ollama llama3.1 :11434</p>
          <p>Delivery simulator</p>
        </article>
      </section>

      {result?.llm_plan && (
        <section>
          <h2>Local LLM Campaign Plan</h2>
          {result.effective_campaign && (
            <div className="campaign">
              <b>{result.effective_campaign.name}</b>
              <span>{result.effective_campaign.brand}</span>
              <span>{result.effective_campaign.product}</span>
              <strong>${Number(result.effective_campaign.budget).toLocaleString()}</strong>
            </div>
          )}
          <div className="metrics">
            {Object.entries(result.llm_plan)
              .filter(([key]) => !['keywords', 'campaign_name', 'brand', 'product'].includes(key))
              .map(([key, value]) => (
                <div key={key}>
                  <b>{key}</b>
                  <strong>{String(value)}</strong>
                </div>
              ))}
          </div>
          <p>
            <b>keywords</b> {result.llm_plan.keywords?.join(', ') || 'none'}
          </p>
          <p className="note">Inventory and delivery are local demo data; campaign interpretation, buyer reference, brand, product, budget, and ranking are driven by this prompt.</p>
        </section>
      )}

      {result && (
        <section className="grid">
          <article>
            <h2>Negotiation Timeline</h2>
            {result.timeline.map((item: any) => (
              <p key={item.round}>
                Round {item.round}: bid ${Number(item.bid_price).toFixed(2)} CPM -{' '}
                <b>{item.response.status === 'completed' ? 'accepted' : 'countered'}</b>
              </p>
            ))}
          </article>

          <article>
            <h2>Selected Inventory</h2>
            <p>
              <b>{result.selected?.name}</b>
            </p>
            <p>{result.selected?.description}</p>
            <p>Buyer score: {result.selected?.buyer_score}</p>
          </article>
        </section>
      )}

      {result?.ranked_products && (
        <section>
          <h2>LLM-Assisted Ranking</h2>
          <div className="table">
            {result.ranked_products.map((product: any) => (
              <div key={product.product_id}>
                <b>{product.name}</b>
                <span>{product.channel}</span>
                <strong>{product.buyer_score}</strong>
              </div>
            ))}
          </div>
        </section>
      )}

      {result?.media_buy && (
        <section>
          <h2>Booking Details</h2>
          <pre>{JSON.stringify(result.media_buy, null, 2)}</pre>
        </section>
      )}

      {delivery && (
        <section>
          <h2>Delivery Dashboard</h2>
          <div className="metrics">
            {Object.entries(delivery.packages[0])
              .filter(([key]) => !['daily', 'product_id'].includes(key))
              .map(([key, value]) => (
                <div key={key}>
                  <b>{key}</b>
                  <strong>{String(value)}</strong>
                </div>
              ))}
          </div>
          <h3>Daily pacing</h3>
          <pre>{JSON.stringify(delivery.packages[0].daily, null, 2)}</pre>
        </section>
      )}

      <footer>
        Audit logs are captured for every buyer and seller protocol call at <code>/audit</code>.
      </footer>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
