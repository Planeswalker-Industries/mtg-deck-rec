import { describe, expect, it } from 'vitest';
import { printingAliases } from './printing-aliases';

describe('printingAliases', () => {
  it('keeps a Secret Lair printed name as a printed alias', () => {
    expect(printingAliases({ name: "Greymond, Avacyn's Stalwart", printed_name: 'Rick, Steadfast Leader' })).toEqual([
      { kind: 'printed', name_normalized: 'rick, steadfast leader' },
    ]);
  });

  it('reads flavor and printed names from both faces of a double-faced printing', () => {
    expect(
      printingAliases({
        name: 'Casal, Lurkwood Pathfinder // Casal, Pathbreaker Owlbear',
        card_faces: [
          { name: 'Casal, Lurkwood Pathfinder', printed_name: "Doric, Nature's Warden" },
          { name: 'Casal, Pathbreaker Owlbear', printed_name: 'Doric, Owlbear Avenger', flavor_name: 'Owlbear Doric' },
        ],
      }),
    ).toEqual([
      { kind: 'flavor', name_normalized: 'owlbear doric' },
      { kind: 'printed', name_normalized: "doric, nature's warden" },
      { kind: 'printed', name_normalized: 'doric, owlbear avenger' },
    ]);
  });

  it('skips a printed name that normalizes to one of the card’s own names', () => {
    expect(printingAliases({ name: 'Vandalblast', printed_name: 'VANDALBLAST' })).toEqual([]);
    expect(
      printingAliases({
        name: 'Havengul Laboratory // Havengul Mystery',
        card_faces: [{ name: 'Havengul Laboratory', printed_name: 'Havengul Laboratory' }, { name: 'Havengul Mystery' }],
      }),
    ).toEqual([]);
  });

  it('keeps a flavor name and gives a name both kinds only once, as flavor', () => {
    expect(printingAliases({ name: 'Brainstorm', flavor_name: 'Mind Wipe', printed_name: 'Mind Wipe' })).toEqual([
      { kind: 'flavor', name_normalized: 'mind wipe' },
    ]);
  });

  it('returns nothing for a printing with neither name', () => {
    expect(printingAliases({ name: 'Sol Ring' })).toEqual([]);
  });
});
