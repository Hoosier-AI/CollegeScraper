import { describe, expect, it } from 'vitest';
import { nameWords, sameName } from '../../src/sources/clubs/matchName.js';
import { matchCard } from '../../src/sources/clubs/mls.js';

const p = (display_name: string, first_name: string | null = null, last_name: string | null = null) => ({ display_name, first_name, last_name });

describe('a roster card and a squad player', () => {
  it('drops page furniture, accents and suffixes', () => {
    expect(nameWords('| Oihane')).toEqual(['oihane']);
    expect(nameWords('Bruninha null')).toEqual(['bruninha']);
    expect(nameWords('Rebeca (ON LOAN)')).toEqual(['rebeca']);
    expect(nameWords('Mateja Đorđević')).toEqual(nameWords('Mateja Djordjević'));
    expect(nameWords('Derrick Etienne Jr.')).toEqual(['derrick', 'etienne']);
  });
  it.each([
    ['Rose Lavelle', p('Rosemary Lavelle', 'Rosemary Kathleen', 'Lavelle')],
    ['Midge Purce', p('Margaret Purce', 'Margaret Melinda', 'Williams-Purce')],
    ['Leo Messi', p('Lionel Messi', 'Lionel Andrés', 'Messi Cuccittini')],
    ['Alonso Martínez', p('Adrián Martínez', 'Adrián Alonso', 'Martínez Batista')],
    ['A.J. Marcucci', p('Anthony Marcucci', 'Anthony Joseph', 'Marcucci Jr.')],
    ['Sergio Reguilón', p('Reguilón', 'Sergio', 'Reguilón Rodríguez')],
    ['Jeong Sangbin', p('Jeong Sang-Bin', 'Sang-Bin', 'Jeong')],
    ['Stas Korzeniowski', p('Stas Kornzeniowski', 'Stas', 'Kornzeniowski')],
    ['Vera', p('Brayan Vera', 'Brayan Emanuel', 'Vera Ramírez')],
    ['Narumi', p('Narumi Miura', 'Narumi', 'Miura')],
    ['Talia Sommer', p('T. Sommer')],
    ['Liz Beardsley', p('E. Beardsley')],
    ['Manny Perez', p('Emanuel Perez', 'Emanuel', 'Perez')],
    ['Beto Avila', p('Roberto Avila', 'Roberto', 'Avila')],
    ['Griffin Price', p('Price')],
  ])('%s is the player', (card, player) => expect(sameName(card, player)).toBe(true));
  it.each([
    // Both were live on the site until 2026-12-22: a teammate's face through the surname alone.
    ['Eric Miller', p('Kamal Miller', 'Kamal Anthony', 'Miller')],
    ['Andre Lewis', p('Sean Lewis', 'Sean Michael', 'Lewis')],
    ['Mauricio Pineda', p('O. Pineda')],
    ['Pat Noonan', p('Pat Smith', 'Pat', 'Smith')],
    ['Jonathan Lewis', p('Jonathan Dean', 'Jonathan', 'Dean')],
  ])('%s is somebody else', (card, player) => expect(sameName(card, player)).toBe(false));
  it('leaves a player without a card when two could be theirs, and never uses a shared placeholder', () => {
    const c = (name: string, asset: string, number: number | null = null) => ({ name, asset, number });
    expect(matchCard([c('Dan Smith', 'a'), c('Danny Smith', 'b')], p('Daniel Smith', 'Daniel', 'Smith'))).toBeNull();
    expect(matchCard([c('Dan Smith', 'a', 4), c('Danny Smith', 'b', 9)], { ...p('Daniel Smith', 'Daniel', 'Smith'), number: 9 })?.asset).toBe('b');
    expect(matchCard([c('Eric Miller', 'a', 15)], { ...p('Kamal Miller', 'Kamal', 'Miller'), number: 4 })).toBeNull();
    expect(matchCard([c('Shamit Shome', 'x'), c('Javier Garcia', 'x')], p('Shamit Shome', 'Shamit', 'Shome'))).toBeNull();
    // The same player in several pictures: the first one.
    expect(matchCard([c('Rose Lavelle', 'a'), c('Rose Lavelle', 'b')], p('Rosemary Lavelle', 'Rosemary', 'Lavelle'))?.asset).toBe('a');
  });
});
