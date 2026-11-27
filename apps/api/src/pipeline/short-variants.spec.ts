import { planShortVariants } from './short-variants';

it('creates distinct chronological windows that fit the requested duration targets', () => {
  const scenes = Array.from({ length: 12 }, (_, index) => ({ id: String(index), duration: 5 }));
  const variants = planShortVariants(scenes);
  expect(variants.map(({ label, duration }) => [label, duration])).toEqual([['15s', 15], ['30s', 30], ['60s', 60]]);
  expect(variants[0].scenes.map(({ id }) => id)).toEqual(['0', '1', '2']);
  expect(variants[2].scenes).toEqual(scenes);
});

it('skips duplicate windows and scenes that cannot fit a Short variant', () => {
  expect(planShortVariants([{ id: 'too-long', duration: 75 }, { id: 'short', duration: 8 }])).toEqual([
    { label: '15s', duration: 8, scenes: [{ id: 'short', duration: 8 }] },
  ]);
  expect(planShortVariants([])).toEqual([]);
});
