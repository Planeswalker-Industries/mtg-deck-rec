import { describe, expect, it } from 'vitest';
import type { TourPreferences } from '../contract';
import { mergeTours, type LocalTours } from './merge';

const ME = 'player-a';
const local = (seen: string[], synced: LocalTours['synced'] = null): LocalTours => ({ seen, synced });
const account = (seen: string[], on: boolean | null = null): TourPreferences => ({ account: ME, seen, on });
const SIGNED_OUT: TourPreferences = { account: null, seen: [], on: null };

describe('mergeTours', () => {
  it('leaves a signed-out browser as it is', () => {
    const synced = { account: ME, ids: ['add'] };
    expect(mergeTours(local(['add', 'cut'], synced), SIGNED_OUT)).toEqual({ seen: ['add', 'cut'], on: null, send: [], synced });
  });

  it('carries what the browser finished to a new account: the first visit after the release', () => {
    const merged = mergeTours(local(['build-start', 'journey', 'add']), account([]));
    expect(merged.seen).toEqual(['build-start', 'journey', 'add']);
    expect(merged.send).toEqual(['build-start', 'journey', 'add']);
  });

  it('counts a tour seen in either, and sends only what the account lacks', () => {
    const merged = mergeTours(local(['add', 'cut']), account(['add', 'swap']));
    expect(merged.seen.toSorted()).toEqual(['add', 'cut', 'swap']);
    expect(merged.send).toEqual(['cut']);
  });

  it('sends nothing when the account has them all', () => {
    expect(mergeTours(local(['add']), account(['add', 'cut'])).send).toEqual([]);
    expect(mergeTours(local([]), account([])).send).toEqual([]);
  });

  it('shows the tours again when tutorials were restarted on another device', () => {
    const merged = mergeTours(local(['add', 'cut'], { account: ME, ids: ['add', 'cut'] }), account([], true));
    expect(merged).toEqual({ seen: [], on: true, send: [], synced: { account: ME, ids: [] } });
  });

  it('keeps a tour finished signed out after a restart elsewhere', () => {
    const merged = mergeTours(local(['add', 'cut'], { account: ME, ids: ['add'] }), account([]));
    expect(merged.seen).toEqual(['cut']);
    expect(merged.send).toEqual(['cut']);
  });

  it('merges everything for another account in the same browser', () => {
    const merged = mergeTours(local(['add'], { account: 'player-b', ids: ['add'] }), account(['cut']));
    expect(merged.seen.toSorted()).toEqual(['add', 'cut']);
    expect(merged.send).toEqual(['add']);
  });

  it('sends a tour again when its first send never landed', () => {
    // Sent once and lost: the browser marks as synced only what the account answered with.
    const first = mergeTours(local(['add']), account([]));
    expect(mergeTours({ seen: first.seen, synced: first.synced }, account([])).send).toEqual(['add']);
  });

  it('takes the switch from the account only once it was set there', () => {
    expect(mergeTours(local([]), account([], null)).on).toBeNull();
    expect(mergeTours(local([]), account([], false)).on).toBe(false);
    expect(mergeTours(local([]), account([], true)).on).toBe(true);
  });

  it('never sends what the server would refuse', () => {
    const merged = mergeTours(local(['Not a tour!', 'add']), account([]));
    expect(merged.send).toEqual(['add']);
    expect(merged.seen).toEqual(['Not a tour!', 'add']);
  });

  it('keeps retired and unknown ids', () => {
    expect(mergeTours(local(['commander']), account(['journey'])).seen).toEqual(['journey', 'commander']);
  });
});
