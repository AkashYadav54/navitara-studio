import { sceneStarts } from '@navitara/shared';

it('keeps true cuts while overlapping eligible transitions by half a second', () => {
  expect(sceneStarts([
    { duration: 2, transition: 'fade' },
    { duration: 2, transition: 'none' },
    { duration: 1, transition: 'wipeleft' },
    { duration: 2, transition: 'fade' },
    { duration: 2, transition: 'none' },
  ])).toEqual([0, 1.5, 3.5, 4.5, 6]);
});
