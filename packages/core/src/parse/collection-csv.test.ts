import { describe, expect, it } from 'vitest';
import { parseCollectionCsv } from './collection-csv';
import { parseCollectionExport, parseCollectionText } from './collection';
import { splitCollectionRows } from './collection-rows';

const MANABOX =
  'Name,Set code,Set name,Collector number,Foil,Rarity,Quantity,ManaBox ID,Scryfall ID,Purchase price,Misprint,Altered,Condition,Language,Purchase price currency,Added\n' +
  'Goblin Glasswright // Craft with Pride,SOS,Secrets of Strixhaven,117,foil,common,1,112687,c85c5f06-dd31-4e2c-97be-2f64d65069ea,0.28,false,false,near_mint,en,USD,2026-08-12T01:13:03.435Z\n' +
  '"Page, Loose Leaf",SOS,Secrets of Strixhaven,250,normal,common,1,112642,8c6fecfd-8241-4cf0-b1eb-19472b99e0ed,0.24,false,false,near_mint,en,USD,2026-08-12T01:13:03.512Z\n' +
  'Elemental Mascot,SOS,Secrets of Strixhaven,185,normal,common,3,111741,c507eb1c-48e9-4d28-bb2d-71f2a9df9ab0,0.13,false,false,near_mint,en,USD,2026-08-12T01:13:03.444Z\n';

describe('parseCollectionCsv', () => {
  it('reads a ManaBox export, keeping the Scryfall id', () => {
    expect(parseCollectionCsv(MANABOX)).toEqual([
      {
        rowNo: 1,
        quantity: 1,
        name: 'Goblin Glasswright // Craft with Pride',
        scryfallId: 'c85c5f06-dd31-4e2c-97be-2f64d65069ea',
        setCode: 'SOS',
        collectorNumber: '117',
        finish: 'foil',
        lang: 'en',
        condition: 'near_mint',
      },
      {
        rowNo: 2,
        quantity: 1,
        name: 'Page, Loose Leaf',
        scryfallId: '8c6fecfd-8241-4cf0-b1eb-19472b99e0ed',
        setCode: 'SOS',
        collectorNumber: '250',
        lang: 'en',
        condition: 'near_mint',
      },
      {
        rowNo: 3,
        quantity: 3,
        name: 'Elemental Mascot',
        scryfallId: 'c507eb1c-48e9-4d28-bb2d-71f2a9df9ab0',
        setCode: 'SOS',
        collectorNumber: '185',
        lang: 'en',
        condition: 'near_mint',
      },
    ]);
  });

  it('reads Moxfield column names', () => {
    const rows = parseCollectionCsv(
      'Count,Name,Edition,Condition,Language,Foil,Collector Number\n2,Sol Ring,C21,Near Mint,English,foil,263\n',
    );
    expect(rows).toEqual([
      {
        rowNo: 1,
        quantity: 2,
        name: 'Sol Ring',
        setCode: 'C21',
        collectorNumber: '263',
        finish: 'foil',
        lang: 'en',
        condition: 'Near Mint',
      },
    ]);
  });

  it('reads Archidekt column names, including an etched finish', () => {
    const rows = parseCollectionCsv(
      'Quantity,Name,Finish,Condition,Language,Edition Name,Edition Code,Scryfall ID,Collector Number\n' +
        '1,Wrath of God,Etched,NM,en,Double Masters 2022,2X2,aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee,12\n',
    );
    expect(rows[0]).toMatchObject({ name: 'Wrath of God', finish: 'etched', setCode: '2X2', collectorNumber: '12' });
  });

  it('reads TCGplayer column names and prefers Simple Name over Product Name', () => {
    const rows = parseCollectionCsv(
      'Quantity,Name,Simple Name,Set,Card Number,Set Code,Printing,Condition,Product ID\n' +
        '3,Sol Ring (Foil),Sol Ring,Commander 2021,263,C21,Foil,Near Mint,123456\n',
    );
    expect(rows[0]).toMatchObject({
      name: 'Sol Ring',
      quantity: 3,
      setCode: 'C21',
      collectorNumber: '263',
      finish: 'foil',
      tcgplayerId: 123456,
    });
  });

  it('treats unreadable hints as absent rather than failing the row', () => {
    const rows = parseCollectionCsv(
      'Name,Quantity,Set code,Scryfall ID,Foil,Language,Collector number\n' +
        'Sol Ring,,Secrets of Strixhaven,not-a-uuid,sparkly,Englishe,263.0\n',
    );
    // The set name, the bad id, the unknown finish and the too-long language are all dropped; the card survives.
    expect(rows).toEqual([{ rowNo: 1, quantity: 1, name: 'Sol Ring', collectorNumber: '263' }]);
  });

  it('ignores columns it does not know', () => {
    const rows = parseCollectionCsv('Name,Quantity,Purchase price,Tags,Added\nSol Ring,2,4.20,ramp,2026-01-01\n');
    expect(rows).toEqual([{ rowNo: 1, quantity: 2, name: 'Sol Ring' }]);
  });

  it('skips rows with nothing to match on', () => {
    expect(parseCollectionCsv('Name,Quantity\n,3\nSol Ring,1\n')).toEqual([{ rowNo: 2, quantity: 1, name: 'Sol Ring' }]);
  });

  it('returns nothing for an empty file', () => {
    expect(parseCollectionCsv('')).toEqual([]);
  });
});

/** Each app's columns, with rows made up here. Where a header was confirmed is noted per app. */
describe('collection exports by app', () => {
  // A real export's header (Tests/mtggoldfish-real-export.csv in StepKie/MtgCsvHelper) and mtggoldfish.com/help/import_formats.
  it('reads MTGGoldfish', () => {
    const rows = parseCollectionCsv(
      'Card,Set ID,Set Name,Quantity,Foil,Variation,Collector Number,Scryfall ID\n' +
        'Sol Ring,C21,Commander 2021,2,regular,"",263,\n' +
        'Wrath of God,2X2,Double Masters 2022,1,FOIL_ETCHED,"",12,\n',
    );
    expect(rows).toEqual([
      { rowNo: 1, quantity: 2, name: 'Sol Ring', setCode: 'C21', collectorNumber: '263' },
      { rowNo: 2, quantity: 1, name: 'Wrath of God', setCode: '2X2', collectorNumber: '12', finish: 'etched' },
    ]);
  });

  // Real exports: tests/resources/dragon-shield.csv in Chazmus/dragonshield-converter.
  it('reads Dragon Shield, whose first line is sep=', () => {
    const rows = parseCollectionCsv(
      '"sep=,"\r\n' +
        'Folder Name,Quantity,Trade Quantity,Card Name,Set Code,Set Name,Card Number,Condition,Printing,Language,Price Bought,Date Bought,LOW,MID,MARKET\r\n' +
        'Binder,3,1,"Page, Loose Leaf",SOS,Secrets of Strixhaven,250,NearMint,Rainbow Foil,Japanese,0.10,2026-01-01,0.1,0.2,0.3\r\n' +
        'Binder,1,0,Sol Ring,C21,Commander 2021,263,LightPlayed,Normal,Traditional Chinese,0.10,2026-01-01,0.1,0.2,0.3\r\n',
    );
    expect(rows).toEqual([
      {
        rowNo: 1,
        quantity: 3,
        name: 'Page, Loose Leaf',
        setCode: 'SOS',
        collectorNumber: '250',
        finish: 'foil',
        lang: 'ja',
        condition: 'NearMint',
      },
      { rowNo: 2, quantity: 1, name: 'Sol Ring', setCode: 'C21', collectorNumber: '263', lang: 'zht', condition: 'LightPlayed' },
    ]);
  });

  // The player picks the columns. Real files: ExampleFiles/Basic/DelverExport.csv (tabs) in venryx/urza-gatherer-scripts;
  // "Edition code" and "Collector's number" are what internetblacksmith/deck_vault's importer expects.
  it('reads Delver Lens, whose quantities end in x', () => {
    expect(
      parseCollectionCsv('Name,Edition code,Collector\'s number,QuantityX,Foil,Scryfall ID\n"Sol Ring","C21","263","2x","Foil",""\n'),
    ).toEqual([{ rowNo: 1, quantity: 2, name: 'Sol Ring', setCode: 'C21', collectorNumber: '263', finish: 'foil' }]);
    expect(
      parseCollectionCsv(
        'QuantityX\tName\tEdition\tFoil\tPrice\tScryfall ID\tMultiverseID\tDelver Local ID\tTCGPlayer productID\n' +
          '12x\tSol Ring\tCommander 2021\t\t$0.15\taaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\t1\t7\t222148\n',
      ),
    ).toEqual([{ rowNo: 1, quantity: 12, name: 'Sol Ring', scryfallId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', tcgplayerId: 222148 }]);
  });

  // A real export's header: exports/echomtg-export-1.csv in xerodok/echomtg-to-tcgplayer.
  it('reads EchoMTG, which counts foils in a column of their own', () => {
    const rows = parseCollectionCsv(
      'Reg Qty,Foil Qty,Name,Set,Rarity,Acquired,Language,Date Acquired,Set Code,Collector Number,Condition,Marked as Trade,note,echo_inventory_id,tcgid,echoid\n' +
        '2,1,Sol Ring,Commander 2021,Uncommon,1.50,JP,10/03/2025,C21,263,NM,0, ,1,575160,2\n' +
        '0,1,Arcane Signet,Commander 2021,Common,0.50,EN,10/03/2025,C21,234,NM,0, ,3,,4\n' +
        '0,0,Opt,Dominaria,Common,0.50,EN,10/03/2025,DOM,60,NM,0, ,5,,6\n',
    );
    const solRing = {
      rowNo: 1,
      name: 'Sol Ring',
      tcgplayerId: 575160,
      setCode: 'C21',
      collectorNumber: '263',
      lang: 'ja',
      condition: 'NM',
    };
    expect(rows).toEqual([
      { ...solRing, quantity: 2 },
      { ...solRing, quantity: 1, finish: 'foil' },
      { rowNo: 2, quantity: 1, name: 'Arcane Signet', setCode: 'C21', collectorNumber: '234', finish: 'foil', lang: 'en', condition: 'NM' },
    ]);
  });

  // A real export's header: Tests/deckbox-real-export.csv in StepKie/MtgCsvHelper. "Edition" is the set's name.
  it('reads Deckbox', () => {
    const rows = parseCollectionCsv(
      'Count,Tradelist Count,Name,Edition,Edition Code,Card Number,Condition,Language,Foil,Signed,Artist Proof,Altered Art,Misprint,Promo,Textless,Printing Id,Printing Note,Tags,My Price\n' +
        '4,1,"Page, Loose Leaf",Secrets of Strixhaven,sos,250,Near Mint,Chinese,foil,,,,,,,1,,,\n',
    );
    expect(rows).toEqual([
      {
        rowNo: 1,
        quantity: 4,
        name: 'Page, Loose Leaf',
        setCode: 'SOS',
        collectorNumber: '250',
        finish: 'foil',
        lang: 'zhs',
        condition: 'Near Mint',
      },
    ]);
  });

  // The two headers BKurler/ManaDesk's TappedOut importer reads; its test holds a real deck export.
  it('reads TappedOut, whose Printing is a set code', () => {
    expect(parseCollectionCsv('Board,Qty,Name,Printing,Foil,Alter,Signed,Condition,Language\nmain,2,Sol Ring,C21,pre,,,NM,EN\n')).toEqual([
      { rowNo: 1, quantity: 2, name: 'Sol Ring', setCode: 'C21', finish: 'foil', lang: 'en', condition: 'NM' },
    ]);
    expect(
      parseCollectionCsv('Qty,Name,Set,Set Number,Foil,Alter,Signed,Condition,Languange,Proxy\n3,Sol Ring,C21,263,,,,NM,JP,\n'),
    ).toEqual([{ rowNo: 1, quantity: 3, name: 'Sol Ring', setCode: 'C21', collectorNumber: '263', lang: 'ja', condition: 'NM' }]);
  });

  it('reads a spreadsheet saved with semicolons', () => {
    expect(parseCollectionCsv('Name;Set code;Quantity\nPage, Loose Leaf;SOS;2\n')).toEqual([
      { rowNo: 1, quantity: 2, name: 'Page, Loose Leaf', setCode: 'SOS' },
    ]);
  });

  it("turns ManaBox's own language codes into Scryfall's", () => {
    expect(parseCollectionCsv('Name,Quantity,Language\nSol Ring,1,zh_CN\nSol Ring,1,ko\n').map((r) => r.lang)).toEqual(['zhs', 'ko']);
  });
});

describe('quantities', () => {
  const quantities = (...cells: string[]) =>
    parseCollectionCsv(`Name,Quantity\n${cells.map((cell) => `Sol Ring,${cell}`).join('\n')}\n`).map((r) => r.quantity);

  it('reads the ways an export writes a number', () => {
    expect(quantities('4', '2x', 'x3', '5.0', '"1,000"')).toEqual([4, 2, 3, 5, 1000]);
  });

  it('reports a quantity it cannot read as a skipped line, never as one copy', () => {
    const rows = parseCollectionCsv('Name,Quantity\nSol Ring,two\nOpt,-1\nArcane Signet,1.5\nPlains,3\n');
    expect(splitCollectionRows(rows)).toEqual({ rows: [{ rowNo: 4, quantity: 3, name: 'Plains' }], skipped: [1, 2, 3] });
  });

  it('counts one copy without a quantity column, and none for a zero', () => {
    expect(parseCollectionCsv('Name,Set code\nSol Ring,C21\n')[0]?.quantity).toBe(1);
    expect(quantities('0', '2')).toEqual([2]);
  });
});

describe('parseCollectionExport', () => {
  it('keeps the rows of ManaBox lists apart from binders and decks', () => {
    const { rows, listRows } = parseCollectionExport(
      'Binder Name,Binder Type,Name,Quantity\nBox,binder,Sol Ring,1\nLiesa,deck,Opt,1\nWants,list,Mox Opal,4\n',
    );
    expect(rows.map((r) => r.name)).toEqual(['Sol Ring', 'Opt']);
    expect(listRows).toEqual([{ rowNo: 3, quantity: 4, name: 'Mox Opal' }]);
  });

  it('reads a Magic Online file, sideboard included', () => {
    const dek =
      '<Deck><Cards CatID="1" Quantity="4" Sideboard="false" Name="Opt" /><Cards CatID="2" Quantity="1" Sideboard="true" Name="Negate" /></Deck>';
    expect(parseCollectionExport(dek).rows).toEqual([
      { rowNo: 1, name: 'Opt', quantity: 4 },
      { rowNo: 2, name: 'Negate', quantity: 1 },
    ]);
  });
});

describe('parseCollectionText routing', () => {
  it('sends a CSV export to the CSV parser', () => {
    expect(parseCollectionText(MANABOX)[0]).toMatchObject({ scryfallId: 'c85c5f06-dd31-4e2c-97be-2f64d65069ea' });
  });

  it('still reads the text export, which is what the apps share with deck exports', () => {
    expect(parseCollectionText('1 Goblin Glasswright // Craft with Pride (SOS) 117 *F*')).toEqual([
      { rowNo: 1, name: 'Goblin Glasswright // Craft with Pride', quantity: 1, setCode: 'SOS', collectorNumber: '117', finish: 'foil' },
    ]);
  });
});
