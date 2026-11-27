import { failFromResponse } from './errors';

it('identifies an ElevenLabs unusual-activity response as an account restriction', async () => {
  const response = Response.json({ detail: { status: 'detected_unusual_activity' } }, { status: 401 });

  await expect(failFromResponse('elevenlabs', response))
    .rejects.toMatchObject({ kind: 'account_restricted' });
});
