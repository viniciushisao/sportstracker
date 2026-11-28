import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageObjects, parseCompetition, standingsLink } from '../src/cbv/parse.js';
import { competition, fixture, modifiedPage, menUrl } from './helpers.js';
const parse = (games: string, standings = fixture('men-standings')) => parseCompetition(games, standings, 'men', '2026-2027', menUrl, menUrl + '/classificacao');
for (const gender of ['men', 'women'] as const) test(`real ${gender} pages provide complete schedule and standings`, () => {
  const data = competition(gender);
  assert.equal(data.matches.length, 132); assert.equal(data.standings.length, 12);
  assert.equal(new Set(data.matches.map(m => m.id)).size, 132);
  assert.deepEqual(data.coverageWarnings, []);
  assert.ok(data.standings.every(s => s.points === 0));
  assert.equal(data.matches[0]!.startsAt, gender === 'men' ? '2026-10-24T21:30:00.000Z' : '2026-10-17T21:30:00.000Z');
});
test('finds the actual current standings navigation', () => assert.equal(standingsLink(fixture('men'), menUrl), menUrl + '/classificacao'));
test('historical official pages preserve completed scores and playoff games', () => {
  const data = parseCompetition(fixture('history'), fixture('history-standings'), 'men', '2025-2026', menUrl, menUrl + '/classificacao');
  assert.equal(data.matches.length, 147);
  assert.equal(data.matches[0]!.homeSets, 3); assert.equal(data.matches[0]!.awaySets, 1);
  assert.equal(data.matches[0]!.status, 'finished'); assert.equal(data.standings[0]!.points, 54);
  assert.ok(data.matches.some(m => m.phase.includes('SEMIFINAL')));
});
test('rejects stale season instead of silently substituting history', () => assert.throws(() => parse(fixture('history')), /season differs/));
test('rejects wrong competition', () => assert.throws(() => parse(fixture('women')), /competition/));
test('missing page data is not an empty day', () => assert.throws(() => pageObjects('<h1>No data</h1>'), /missing/));
test('truncated standings fail roster validation', () => {
  const html = modifiedPage('standings', d => d.teams.pop());
  assert.throws(() => parse(fixture('men'), html), /rosters differ/);
});
test('missing schedule match returns a coverage warning', () => {
  const html = modifiedPage('games', d => d.matchesByRound['TURNO - RODADA 1'].pop());
  assert.equal(parse(html).coverageWarnings?.length, 1);
});
test('identical duplicate records are deduplicated', () => {
  const html = modifiedPage('games', d => d.matchesByRound['TURNO - RODADA 1'].push(d.matchesByRound['TURNO - RODADA 1'][0]));
  assert.equal(parse(html).matches.length, 132);
});
test('conflicting duplicates fail', () => {
  const html = modifiedPage('games', d => d.matchesByRound['TURNO - RODADA 1'].push({ ...d.matchesByRound['TURNO - RODADA 1'][0], HomeTeam: 'Different' }));
  assert.throws(() => parse(html), /Conflicting/);
});
test('unknown time or timezone fails safely rather than inventing an instant', () => {
  for (const date of [null, '2026-10-24T18:30:00', '2026-02-30T18:30:00-03:00']) {
    assert.throws(() => parse(modifiedPage('games', d => d.matchesByRound['TURNO - RODADA 1'][0].MatchDateTime = date)));
  }
});
test('invalid score fails; live and postponed status preserved', () => {
  assert.throws(() => parse(modifiedPage('games', d => Object.assign(d.matchesByRound['TURNO - RODADA 1'][0], { isFinished: true, WonSetHome: 2, WonSetGuest: 2 }))), /score/);
  const live = parse(modifiedPage('games', d => Object.assign(d.matchesByRound['TURNO - RODADA 1'][0], { isLive: true, WonSetHome: 1 })));
  assert.equal(live.matches[0]!.status, 'live');
  const delayed = parse(modifiedPage('games', d => d.matchesByRound['TURNO - RODADA 1'][0].postponed = true));
  assert.equal(delayed.matches[0]!.status, 'postponed');
});
test('missing points are not interpreted as zero', () => assert.throws(() => parse(fixture('men'), modifiedPage('standings', d => delete d.teams[0].points)), /standings/));

test('accepts a complete first leg before CBV publishes the return leg', () => {
  const html = modifiedPage('games', d => {
    for (const key of Object.keys(d.matchesByRound)) if (key.startsWith('RETURNO')) delete d.matchesByRound[key];
  });
  assert.equal(parse(html).matches.length, 66);
});
test('reports partial first and return legs without failing', () => {
  for (const prefix of ['TURNO', 'RETURNO']) {
    const html = modifiedPage('games', d => d.matchesByRound[`${prefix} - RODADA 1`].pop());
    assert.match(parse(html).coverageWarnings![0]!, /65\/66 matches published; 1 missing/);
  }
});
test('rejects duplicated pairings with different match IDs', () => {
  const html = modifiedPage('games', d => {
    const round = d.matchesByRound['TURNO - RODADA 1'];
    round[1] = { ...round[0], ChampionshipMatch_ID: round[1].ChampionshipMatch_ID };
  });
  assert.throws(() => parse(html), /duplicated pairings/);
});

test('preserves published standings statistics and rejects missing values', () => {
  const data = parseCompetition(fixture('history'), fixture('history-standings'), 'men', '2025-2026', menUrl, menUrl + '/classificacao');
  const row = data.standings[0]!;
  assert.deepEqual([row.played, row.wins, row.losses, row.points], [22, 17, 5, 54]);
  for (const field of ['matches', 'wins', 'losses']) {
    assert.throws(() => parse(fixture('men'), modifiedPage('standings', d => delete d.teams[0][field])), /standings/);
  }
});

test('reads broadcast names and tolerates absent channel metadata', () => {
  assert.deepEqual(competition().matches[0]!.broadcasters, ['SporTV 2']);
  const html = modifiedPage('games', d => {
    const match = d.matchesByRound['TURNO - RODADA 1'][0];
    delete match.custom_data;
    match.channel = { Denomination: 'GE TV' };
  });
  assert.deepEqual(parse(html).matches[0]!.broadcasters, ['GE TV']);
  const missing = modifiedPage('games', d => {
    const match = d.matchesByRound['TURNO - RODADA 1'][0];
    delete match.custom_data;
    match.channel = '$undefined';
  });
  assert.deepEqual(parse(missing).matches[0]!.broadcasters, []);
});

test('empty rounds and an unpublished team schedule produce coverage notes', () => {
  const emptyRound = parse(modifiedPage('games', d => d.matchesByRound['TURNO - RODADA 1'] = []));
  assert.match(emptyRound.coverageWarnings![0]!, /60\/66 matches published; 6 missing/);
  const missingTeam = parse(modifiedPage('games', d => {
    const team = d.matchesByRound['TURNO - RODADA 1'][0].HomeTeam_ID;
    for (const key of Object.keys(d.matchesByRound)) {
      d.matchesByRound[key] = d.matchesByRound[key].filter((m: any) => m.HomeTeam_ID !== team && m.GuestTeam_ID !== team);
    }
  }));
  assert.equal(missingTeam.standings.length, 12);
  assert.equal(missingTeam.coverageWarnings?.length, 2);
  assert.ok(missingTeam.coverageWarnings!.every(w => w.includes('55/66')));
});

test('reconciles a changed schedule ID by unique normalized name before checking coverage', () => {
  const original = competition().matches[0]!.home;
  const html = modifiedPage('games', d => {
    const match = d.matchesByRound['TURNO - RODADA 1'][0];
    match.HomeTeam_ID = 9999999;
    match.HomeTeam = match.HomeTeam.toLowerCase().replace(/ /g, '  ');
  });
  const events: unknown[] = [];
  const data = parseCompetition(html, fixture('men-standings'), 'men', '2026-2027',
    menUrl, menUrl + '/classificacao', event => events.push(event));
  assert.equal(data.matches[0]!.home.id, original.id);
  assert.deepEqual(data.coverageWarnings, []);
  assert.equal(events.length, 1);
});

test('rejects an ambiguous standings name for an unknown schedule ID', () => {
  const html = modifiedPage('games', d => d.matchesByRound['TURNO - RODADA 1'][0].HomeTeam_ID = 9999999);
  const original = competition().matches[0]!.home;
  const standings = modifiedPage('standings', d => {
    d.teams.find((row: { teamId: string }) => !original.id.endsWith(':' + row.teamId)).teamName = original.name;
  });
  assert.throws(() => parse(html, standings), /9999999.*2 standings matches/);
});
