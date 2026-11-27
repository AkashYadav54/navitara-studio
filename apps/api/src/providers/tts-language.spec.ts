import { TtsService } from './tts.service';

jest.mock('../common/storage', () => ({
  putFile: jest.fn(),
  fileExists: jest.fn().mockResolvedValue(true),
}));

afterEach(() => jest.restoreAllMocks());

it('isolates forced languages in the narration cache and leaves Hinglish on automatic detection', async () => {
  const rows = new Map<string, { cacheKey: string }>();
  const voices = {
    findOneBy: jest.fn(async ({ cacheKey }) => rows.get(cacheKey)),
    create: jest.fn((row) => row),
    save: jest.fn(async (row) => { rows.set(row.cacheKey, row); return row; }),
  };
  const credentials = { get: jest.fn().mockResolvedValue({ key: 'fixture', plan: 'paid' }) };
  const usage = { record: jest.fn(), withCredits: jest.fn(async (_workspace, _provider, _kind, _amount, _unit, _cost, run) => run()) };
  const worker = { probe: jest.fn().mockResolvedValue({ duration: 1 }) };
  const tts = new TtsService(credentials as never, usage as never, worker as never, voices as never);
  const request = jest.spyOn(global, 'fetch').mockImplementation(async () => new Response('fixture audio'));
  const generate = (language?: string) => tts.synthesize('workspace', null, null, 'elevenlabs', 'TestVoice123', 'Same words', {}, language);

  await generate('Hindi');
  await generate('English');
  await generate('Hinglish');
  await expect(generate('Hindi')).resolves.toMatchObject({ cached: true });
  await expect(generate()).resolves.toMatchObject({ cached: true });

  expect(request.mock.calls.map(([, options]) => JSON.parse(String(options?.body)).language_code))
    .toEqual(['hi', 'en', undefined]);
});
