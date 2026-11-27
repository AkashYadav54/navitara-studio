import type { CredentialsService } from './credentials.service';
import { GeminiProvider, GroqProvider, LlmService } from './llm.providers';

const credentials = {
  has: jest.fn(async () => true),
  get: jest.fn(async () => ({ key: 'fixture', plan: null })),
} as unknown as CredentialsService;

afterEach(() => jest.restoreAllMocks());

it('uses the other configured provider when the preferred model is unavailable', async () => {
  const gemini = new GeminiProvider(credentials);
  const groq = new GroqProvider(credentials);
  const llm = new LlmService(credentials, gemini, groq);
  jest.spyOn(global, 'fetch')
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'A usable response' } }] }));

  await expect(llm.generate('workspace', { system: 'Be concise', user: 'Example' }))
    .resolves.toEqual({ provider: 'groq', text: 'A usable response' });
});

it('requires the configured Groq model to be available to the key', async () => {
  const groq = new GroqProvider(credentials);
  jest.spyOn(global, 'fetch').mockResolvedValue(Response.json({ data: [{ id: 'different-model', active: true }] }));

  await expect(groq.test('fixture')).rejects.toMatchObject({ kind: 'unavailable' });
});
