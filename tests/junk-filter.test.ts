import { describe, it, expect } from 'vitest';
import { junkArtist, junkTitle, junkTrack } from '../src/shared/taste';

describe('junkArtist — canali-compilation riconosciuti', () => {
  const junk = ['Sonami_production', 'Fresh Beatz', 'Reggaeton Latino', "Don's Tunes",
    'Classical Music for Brain Power', 'THE GYM BEATS', 'Jazz and Blues Experience',
    'AI-Music', 'LUNA ITALIANA', 'Male singer with guitar', 'Group of singers with guitar',
    'Lofi Fruits Music', 'Latino Mix',
    'Nabis Lyrics', 'Slow Acoustic', 'Synthwave Nation', 'The Big 80s Guys', '𝘀𝗮𝗱 𝘁𝗵𝗶𝗻𝗴𝘀',
    'Highway Roots Music', 'Cafe Music', 'Hot Beat Universe', 'Flashback Grooves',
    'Aloha Vibes', 'Soul Vinyl Lounge'];
  // Canali ambigui a livello artista (parola a rischio falso positivo) ma i cui
  // upload muoiono comunque sul titolo:
  for (const [a, t] of [['Motown Legend', 'Best Motown Hits of All Time'],
    ['Beach Bossa Deluxe', 'Beach Bossa Nova Classics'],
    ['Morning Serenity', 'Peaceful Chill Playlist'],
    ['Lumosound', '3 Hours of Chill Lofi Music']])
    it(`${a} → titolo junk`, () => expect(junkTitle(t)).toBe(true));
  for (const a of junk) it(a, () => expect(junkArtist(a)).toBe(true));
});

describe('junkArtist — artisti veri NON toccati', () => {
  const real = ['John Legend', 'Central Cee', 'Fleet Foxes', 'Massive Attack', 'The Beat',
    'Culture Club', 'Panic! at the Disco', 'Mix Master Mike', '2Pac', '50 Cent', '808 State',
    'blink-182', 'Sfera Ebbasta', 'Vasco Rossi', 'Bruno Mars', 'The Jimi Hendrix Experience',
    'Tokyo Ska Paradise', 'Bossa Nostra', 'Vintage Trouble', 'Sleep', 'Peder B. Helland',
    'Stereo MCs', 'The Sounds', 'Third World', 'Sujan Chapagain', 'P. Lion', 'Trallallera',
    'HAIM', 'Coldplay', 'Musiq Soulchild', 'Radiohead', 'Portishead', 'Tom Jobim'];
  for (const a of real) it(a, () => expect(junkArtist(a)).toBe(false));
});

describe('junkTitle — compilation/megamix riconosciuti', () => {
  const junk = ['75 Timeless Jazz Classics', 'Best of 80s RETROWAVE Mix Vol. 2',
    'Spotify Pop Hits 2026', '1 Hour of Island Chill', 'Most Viral Phonk/Funk 2026 🎵',
    'The Best Bossa Nova Songs | Brazilian Music', 'Mix Reggaeton 2025', 'Chill Lofi Beats',
    'Workout Music 2025 💪', 'le più belle canzoni italiane', 'Party Songs Mix Reggaeton 🎶',
    '50 Most Famous Classical Music Masterpieces', 'Relax Getaway - Acoustic Guitar',
    'Romantic Songs That Touch the Heart 💖 Best Love Songs 2026'];
  for (const t of junk) it(t, () => expect(junkTitle(t)).toBe(true));
});

describe('junkTitle — suffissi "(…)" da compilation/mixtape', () => {
  // Leak reali dalla stazione "techno": la guardia "(Extended Mix) ok"
  // lasciava passare anche i suffissi da upload da canale.
  const junk = ['Techno Nun 3 (Rave Techno Mix)', 'Energy Flow (DJ Mix)',
    'Warehouse (Continuous Mix)', 'Main Stage (Festival Mix)', 'Deep Cut (Bootleg)',
    'Anthem (Live Set)', 'Intro (In The Mix)', 'Night Drive (Minimix)', 'Setlist Part 1',
    'The Podcast Ep. 12', 'Live Set 2025'];
  for (const t of junk) it(t, () => expect(junkTitle(t)).toBe(true));
});

describe('junkTitle — suffissi release legittimi NON toccati', () => {
  const real = ['Song (Extended Mix)', 'Track (Club Mix)', 'Hit (Festival Remix)',
    'Bassline (Dub Mix)', 'Original (Radio Mix)', 'Move (VIP Mix)', 'Night (Remix)',
    'After Hours', 'Song (After Hours Remix)', 'Rave', 'Carnival (Festival Edit)'];
  for (const t of real) it(t, () => expect(junkTitle(t)).toBe(false));
});

describe('junkTitle — titoli veri NON toccati', () => {
  const real = ['Relax', 'The Best', 'Uptown Funk', 'Good Vibes', 'Love Song', 'September',
    'Take Five', 'Sweet Dreams (Are Made of This)', 'A Bar Song (Tipsy)',
    'Prayer in C (Robin Schulz Radio Edit)', 'In Da Club', 'Music', 'Work', 'Clair De Lune',
    'Party Rock Anthem', 'Stairway to Heaven', 'Shine On You Crazy Diamond'];
  for (const t of real) it(t, () => expect(junkTitle(t)).toBe(false));
});

describe('junk filter — falsi positivi reali segnalati', () => {
  const realArtists = [
    'TV Girl', 'TV on the Radio', 'Roxy Music', 'Little Mix', 'Imagination',
    'Alien Nation', 'Modern Jazz Quartet', 'Art Blakey & The Jazz Messengers',
    'Chillhop Music', 'Acoustic Alchemy', 'Hit-Boy', 'Gym Class Heroes',
    'Channel Tres', 'Café Tacvba', 'Orchestra Italiana',
  ];
  for (const a of realArtists) it(`artista vero: ${a}`, () => expect(junkArtist(a)).toBe(false));

  const realTitles: [string, string][] = [
    ['Foo Fighters', 'Best of You'],
    ['Taylor Swift', 'Hits Different'],
    ['Tenacious D', 'Tribute'],
    ['Wings', 'Silly Love Songs'],
    ['Dua Lipa', 'Training Season'],
    ['Iron Maiden', '2 Minutes to Midnight'],
    ['Modern Jazz Quartet', 'Django'],
    ['Chillhop Music', 'Snowfall'],
    ['Perturbator', 'Synthwave Dreams'],
    ['Daughter', 'Reverb'],
  ];
  for (const [artist, title] of realTitles) {
    it(`brano vero: ${artist} — ${title}`, () => expect(junkTrack(artist, title, 240)).toBe(false));
  }

  it('una durata oltre 13 minuti non basta da sola a cancellare musica vera', () => {
    expect(junkTrack('Pink Floyd', 'Shine On You Crazy Diamond', 26 * 60)).toBe(false);
    expect(junkTrack('Modern Jazz Quartet', 'Concerto live', 15 * 60)).toBe(false);
  });
});

describe('junk filter — contesto e override', () => {
  it('il suffisso attaccato non basta: Imagination/OSOCITYNATION-style non sono junk per questo', () => {
    expect(junkArtist('Imagination')).toBe(false);
    expect(junkArtist('OSOCITYNATION')).toBe(false);
    expect(junkArtist('alexrainbirdMusic')).toBe(false);
  });

  it('le parole-tema da sole non sono prova di canale; servono più segnali o un titolo da compilation', () => {
    expect(junkArtist('Modern Jazz Quartet')).toBe(false);
    expect(junkArtist('Acoustic Alchemy')).toBe(false);
    expect(junkArtist('Gym Class Heroes')).toBe(false);
    expect(junkTrack('Modern Jazz Quartet', 'Django', 320)).toBe(false);
    expect(junkTrack('Jazz and Blues Experience', '3 Hours of Jazz Music', 3 * 3600)).toBe(true);
  });

  it('un artista verificato dal catalogo non viene trattato come canale per parole/tail ambigue', () => {
    expect(junkArtist('Cafe Music', { verifiedArtist: true })).toBe(false);
    expect(junkTrack('Foo Music', 'Long Song', 20 * 60, { verifiedArtist: true })).toBe(false);
    expect(junkArtist('Nabis Lyrics', { verifiedArtist: true })).toBe(true); // marker esplicito, non ambiguo
  });

  it('peso positivo nel profilo: artista o brano non sono mai spam', () => {
    expect(junkArtist('THE GYM BEATS', { artistWeight: 2 })).toBe(false);
    expect(junkTrack('THE GYM BEATS', 'Best Gym Hits Vol. 2', 3600, { artistWeight: 1 })).toBe(false);
    expect(junkTrack('Compilation Channel', 'Best of 90s Vol. 2', 3600, { trackWeight: 0.5 })).toBe(false);
  });

  it('best of / hits / durate richiedono il contesto da compilation', () => {
    expect(junkTitle('Best of You')).toBe(false);
    expect(junkTitle('Hits Different')).toBe(false);
    expect(junkTitle('2 Minutes to Midnight')).toBe(false);
    expect(junkTitle('Best of 90s')).toBe(true);
    expect(junkTitle('Best of Queen', { artist: 'Queen' })).toBe(true);
    expect(junkTitle('Greatest Hits')).toBe(true);
    expect(junkTitle('Motown Hits of All Time')).toBe(true);
    expect(junkTitle('3 Hours of Chill Lofi Music')).toBe(true);
  });
});
