import { describe, expect, it } from 'vitest';
import type { TagId, TagRef } from '../contract';
import { sharedJobWords } from './shared-jobs';

const tag = (id: string, label: string): TagRef => ({ id: id as TagId, slug: label.replaceAll(' ', '-'), label });
const sweeper = tag('3fb7e4fd-5304-4120-b7c4-8a89f70ad3f0', 'sweeper');
const oneSided = tag('33b97ce5-f156-4332-9ecc-1e0256702f26', 'sweeper-one-sided');
const spot = tag('cc12d27d-1d0e-4849-9551-71caead74d24', 'spot removal');
const removal = tag('444f824c-f910-4530-9dbe-ede7a84cd7f9', 'removal');
const ramp = tag('2f3e4ad7-5e60-41b4-bdbc-653f16869cf6', 'ramp');
const creature = tag('d91e421d-ff87-4aad-a4bf-5aefc51252b6', 'removal-creature');
const artifact = tag('ea1ae714-3500-481b-9bdd-f33c57db8678', 'removal-artifact');

const roles = [
  { key: ramp.id, label: 'Ramp' },
  { key: removal.id, label: 'Removal' },
];
const exact = (...tags: TagRef[]) => tags.map((candidateTag) => ({ candidateTag, via: null, distance: 0 }));

describe('sharedJobWords', () => {
  it('says each job in plain words, once', () => {
    const matched = exact(creature, artifact, tag('1', 'protects-all'), tag('2', 'impulse'), tag('3', 'draw'), tag('4', 'pure draw'));
    expect(sharedJobWords(matched, null, roles)).toEqual([
      'removes creatures',
      'removes artifacts',
      'protects your whole team',
      'looks at the top cards',
      'draws cards',
    ]);
  });

  it('says a tag without plain words by its label, spaced', () => {
    expect(sharedJobWords(exact(tag('5', 'tap fuel-creature')), null, roles)).toEqual(['tap fuel creature']);
  });

  it('leaves out what a Board wipes heading says, one-sided included', () => {
    expect(sharedJobWords(exact(sweeper, oneSided, spot, creature), 'Board wipes', roles)).toEqual([
      'removes one thing at a time',
      'removes creatures',
    ]);
  });

  it('leaves out spot removal under Targeted removal', () => {
    expect(sharedJobWords(exact(spot, sweeper), 'Targeted removal', roles)).toEqual(['removes many at once']);
  });

  it("leaves out a role heading's own tag, and only that", () => {
    expect(sharedJobWords(exact(removal, creature), 'Removal', roles)).toEqual(['removes creatures']);
    expect(sharedJobWords(exact(ramp, removal), 'Ramp', roles)).toEqual(['removes threats']);
    expect(sharedJobWords(exact(removal), 'Compare cards', roles)).toEqual(['removes threats']);
  });

  it('names a looser match by what the two share', () => {
    const looser = [{ candidateTag: oneSided, via: sweeper, distance: 1 }];
    expect(sharedJobWords(looser, null, roles)).toEqual(['removes many at once']);
    expect(sharedJobWords(looser, 'Board wipes', roles)).toEqual([]);
  });
});
