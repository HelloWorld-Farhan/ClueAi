/**
 * Central Configuration & External Endpoints for ClueAI Desktop
 * Single source of truth so no external URLs are scattered across components.
 */

export const GITHUB_OWNER = 'HelloWorld-Farhan';
export const GITHUB_REPO = 'ClueAi';
export const GITHUB_API_BASE = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}`;
export const GITHUB_RELEASES_LATEST = `${GITHUB_API_BASE}/releases/latest`;

export const GOOGLE_SCRIPT_URL =
  import.meta.env.VITE_GOOGLE_SCRIPT_URL ||
  'https://script.google.com/macros/s/AKfycbyWqhztb7GbVlghFBJeusoJ-YcYx-9WPsADg9JbUXTOY-QKTpjR1ivKNyJP3iJ3wzpgKw/exec';

export const PORTFOLIO_URL = 'https://farhan-khalid-portfolio.vercel.app/';
export const CDN_LOGO_URL = `https://cdn.jsdelivr.net/gh/${GITHUB_OWNER}/${GITHUB_REPO}@main/public/logo.png`;
export const SUPPORT_EMAIL = 'clueai.support@gmail.com';

export const AI_ENDPOINTS = {
  groqBase: 'https://api.groq.com/openai/v1',
  groqAudioTranscriptions: 'https://api.groq.com/openai/v1/audio/transcriptions',
  geminiBase: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash',
  anthropicMessages: 'https://api.anthropic.com/v1/messages',
  deepseekBase: 'https://api.deepseek.com',
  deepseekBalance: 'https://api.deepseek.com/user/balance',
  nvidiaBase: 'https://integrate.api.nvidia.com/v1',
  glmBase: 'https://open.bigmodel.cn/api/paas/v4',
} as const;

export const PROVIDER_CONSOLE_URLS = {
  groq: 'https://console.groq.com/keys',
  gemini: 'https://aistudio.google.com/app/apikey',
  claude: 'https://console.anthropic.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
  deepseek: 'https://platform.deepseek.com/api_keys',
  nvidia: 'https://build.nvidia.com/meta/llama-3_1-70b-instruct',
  glm: 'https://bigmodel.cn/',
} as const;
