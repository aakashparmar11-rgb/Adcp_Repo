export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: { id?: string; type?: string; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

export interface LlmTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: object;
  };
}

interface ToolCall {
  function: { name: string; arguments: string };
}

interface LlmResponse {
  message: {
    role: string;
    content?: string;
    tool_calls?: ToolCall[];
  };
}

type ProviderConfig = {
  provider: string;
  apiKey: string;
  model: string;
  apiUrl: string;
  isOllama: boolean;
  region: string;
};

function getConfig(): ProviderConfig {
  const provider = (process.env.LLM_PROVIDER || 'ollama').toLowerCase();
  const apiKey = process.env.LLM_API_KEY || '';
  const model = process.env.LLM_MODEL || (
    provider === 'ollama' ? 'llama3.1'
    : provider === 'bedrock' ? 'anthropic.claude-3-5-haiku-20241022-v1:0'
    : 'qwen/qwen3-coder-480b-a35b-instruct:free'
  );
  const apiUrl = process.env.LLM_API_URL || (
    provider === 'ollama' ? 'http://localhost:11434'
    : 'https://openrouter.ai/api/v1'
  );
  const isOllama = provider === 'ollama' || (provider !== 'bedrock' && apiUrl.includes('localhost'));
  const region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'us-east-1';
  return { provider, apiKey, model, apiUrl, isOllama, region };
}

// Bedrock (Converse) is wired via the AWS SDK v3 so the app can point at any
// foundation model OR a fine-tuned custom model (provisioned inference profile
// ARN) with only an env change — no application code changes.
async function bedrockClient(cfg: ProviderConfig) {
  const { BedrockRuntimeClient } = await import('@aws-sdk/client-bedrock-runtime');
  return new BedrockRuntimeClient({ region: cfg.region });
}

function safeJson(value: string): unknown {
  try { return JSON.parse(value); } catch { return { text: value }; }
}

async function bedrockChat(cfg: ProviderConfig, messages: LlmMessage[], tools?: LlmTool[], temperature = 0.3): Promise<LlmResponse> {
  const { ConverseCommand } = await import('@aws-sdk/client-bedrock-runtime');
  type ConverseInput = ConstructorParameters<typeof ConverseCommand>[0];
  const client = await bedrockClient(cfg);

  const system = messages.filter((m) => m.role === 'system').map((m) => ({ text: m.content }));
  const msgs = messages
    .filter((m) => m.role !== 'system')
    .map((m) => {
      if (m.role === 'tool') {
        return { role: 'user', content: [{ toolResult: { toolUseId: m.tool_call_id || 'tool-1', content: [{ text: m.content }] } }] };
      }
      const content: Record<string, unknown>[] = [];
      if (m.content) content.push({ text: m.content });
      if (m.tool_calls) {
        for (const tc of m.tool_calls) {
          content.push({ toolUse: { toolUseId: tc.id || tc.function.name, name: tc.function.name, input: safeJson(tc.function.arguments) } });
        }
      }
      return { role: m.role === 'assistant' ? 'assistant' : 'user', content };
    });

  const input: ConverseInput = {
    modelId: cfg.model,
    messages: msgs as unknown as ConverseInput['messages'],
    inferenceConfig: { temperature, maxTokens: 4096 },
  };
  if (system.length) input.system = system as ConverseInput['system'];
  if (tools && tools.length) {
    input.toolConfig = {
      tools: tools.map((t) => ({
        toolSpec: { name: t.function.name, description: t.function.description, inputSchema: { json: t.function.parameters } },
      })),
    } as ConverseInput['toolConfig'];
  }

  const res = await client.send(new ConverseCommand(input));
  const content = res.output?.message?.content || [];
  const text = content.filter((x: any) => x.text).map((x: any) => x.text).join('');
  const toolCalls = content.filter((x: any) => x.toolUse).map((x: any) => ({ function: { name: x.toolUse.name, arguments: JSON.stringify(x.toolUse.input ?? {}) } }));
  return { message: { role: 'assistant', content: text || undefined, tool_calls: toolCalls.length ? toolCalls : undefined } };
}

async function bedrockGenerate(cfg: ProviderConfig, prompt: string, format?: 'json'): Promise<string> {
  const { ConverseCommand } = await import('@aws-sdk/client-bedrock-runtime');
  const client = await bedrockClient(cfg);
  const system = format === 'json'
    ? 'Respond with valid JSON only. No markdown, no code fences, no commentary.'
    : undefined;
  const res = await client.send(new ConverseCommand({
    modelId: cfg.model,
    system: system ? [{ text: system }] : undefined,
    messages: [{ role: 'user', content: [{ text: prompt }] }],
    inferenceConfig: { temperature: 0.1, maxTokens: 2048 },
  }));
  const content = res.output?.message?.content || [];
  return content.filter((x: any) => x.text).map((x: any) => x.text).join('') || '';
}

export function createLlmClient() {
  const cfg = getConfig();

  async function chat(messages: LlmMessage[], tools?: LlmTool[], temperature = 0.3): Promise<LlmResponse> {
    if (cfg.provider === 'bedrock') return bedrockChat(cfg, messages, tools, temperature);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120000);
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (!cfg.isOllama && cfg.apiKey) headers['authorization'] = `Bearer ${cfg.apiKey}`;
      if (!cfg.isOllama) {
        const siteUrl = process.env.LLM_SITE_URL || process.env.SITE_URL || 'http://localhost:4000';
        const siteName = process.env.LLM_SITE_NAME || process.env.SITE_NAME || 'AdCP Demo';
        headers['HTTP-Referer'] = siteUrl;
        headers['X-Title'] = siteName;
      }

      const body: Record<string, unknown> = cfg.isOllama
        ? { model: cfg.model, messages, stream: false, options: { temperature } }
        : { model: cfg.model, messages, temperature, stream: false };

      if (tools && tools.length > 0) body.tools = tools;

      const url = cfg.isOllama ? `${cfg.apiUrl}/api/chat` : `${cfg.apiUrl}/chat/completions`;
      const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`${cfg.provider} ${res.status}: ${text.slice(0, 200)}`);
      }
      const data = await res.json();

      if (cfg.isOllama) {
        const raw = data as { message?: { role?: string; content?: string; tool_calls?: ToolCall[] } };
        return { message: { role: raw.message?.role || 'assistant', content: raw.message?.content, tool_calls: raw.message?.tool_calls } };
      }
      const openai = data as { choices?: { message: { role: string; content?: string; tool_calls?: ToolCall[] } }[] };
      if (!openai.choices?.length) throw new Error('No choices in OpenAI response');
      return { message: openai.choices[0].message };
    } finally {
      clearTimeout(timeout);
    }
  }

  async function generate(prompt: string, format?: 'json'): Promise<string> {
    if (cfg.provider === 'bedrock') return bedrockGenerate(cfg, prompt, format);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);
    try {
      if (cfg.isOllama) {
        const body: Record<string, unknown> = { model: cfg.model, prompt, stream: false, options: { temperature: 0.1 } };
        if (format === 'json') body.format = 'json';
        const res = await fetch(`${cfg.apiUrl}/api/generate`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body), signal: controller.signal,
        });
        if (!res.ok) throw new Error(`Ollama returned ${res.status}`);
        const data = await res.json() as { response?: string };
        return data.response || '';
      }
      const messages = [{ role: 'user' as const, content: prompt }];
      const body: Record<string, unknown> = { model: cfg.model, messages, temperature: 0.1, stream: false };
      if (format === 'json') body.response_format = { type: 'json_object' };
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (cfg.apiKey) headers['authorization'] = `Bearer ${cfg.apiKey}`;
      headers['HTTP-Referer'] = process.env.LLM_SITE_URL || process.env.SITE_URL || 'http://localhost:4000';
      headers['X-Title'] = process.env.LLM_SITE_NAME || process.env.SITE_NAME || 'AdCP Demo';
      const res = await fetch(`${cfg.apiUrl}/chat/completions`, {
        method: 'POST', headers,
        body: JSON.stringify(body), signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`${cfg.provider} ${res.status}: ${text.slice(0, 200)}`);
      }
      const data = await res.json() as { choices: { message: { content: string } }[] };
      return data.choices[0]?.message?.content || '';
    } finally {
      clearTimeout(timeout);
    }
  }

  return { chat, generate, provider: cfg.provider, model: cfg.model };
}
