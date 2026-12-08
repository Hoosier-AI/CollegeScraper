import { describe, expect, it } from 'vitest';
import { LIGAMXF_SITES, parseAmerica, parseChivas, parseRayados, parseTigres, parseXolos } from '../../src/sources/clubs/ligamxf.js';
import { hasClubPage } from '../../src/jobs/pro/photos.js';

describe('Liga MX Femenil club squad pages', () => {
  it('Tigres: photo then first and last name headings; the shirt number and the placeholder avatar are dropped', () => {
    const card = (n: number, first: string, last: string, src: string) => `<div data-elementor-type="loop-item" class="e-loop-item"><a href="https://www.tigres.com.mx/es/plantel_femenil/x/">
      <h3 class="elementor-heading-title elementor-size-default">${n}</h3><img width="850" height="1275" src="${src}" alt="">
      <p class="elementor-heading-title elementor-size-default">${first} </p><p class="elementor-heading-title elementor-size-default">${last}</p></a></div>`;
    const html = card(1, 'Cecilia', 'Santiago', 'https://cdn.tigresfans.com/wp-content/uploads/2025/07/28152132/CeciliaSantiago-683x1024.webp')
      + card(9, 'Angélica', 'Antonio', 'https://cdn.tigresfans.com/wp-content/uploads/2024/12/Avatar-TGS-femenil.webp');
    expect(parseTigres(html, LIGAMXF_SITES[14884]!.url)).toEqual([{ name: 'Cecilia Santiago', url: 'https://cdn.tigresfans.com/wp-content/uploads/2025/07/28152132/CeciliaSantiago.webp' }]);
  });
  it("América: the squad inside the page's __NEXT_DATA__", () => {
    const data = { props: { pageProps: { data: { players: { data: [{ shirtNumber: 1, player: { name: 'Celeste Espino', image: { url: 'https://statics-maker.llt-services.com/amx/images/2026/08/26/original/9359fd67-215.png' } } }] } } } } };
    expect(parseAmerica(`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`, LIGAMXF_SITES[14868]!.url))
      .toEqual([{ name: 'Celeste Espino', url: 'https://statics-maker.llt-services.com/amx/images/2026/08/26/original/9359fd67-215.png' }]);
    expect(parseAmerica('<html></html>', 'https://x.mx/')).toEqual([]);
  });
  it('Xolos: the name from the card link, the signed photo kept whole', () => {
    const html = '<a href="/jugadores/628" aria-label="Ver perfil de Roselord Borgella" class="card"><img alt="" src="https://xolos-media.t3.storageapi.dev/player/profile/f7f9.webp?X-Amz-Expires=21600&amp;X-Amz-Signature=abc" /><span>7</span></a>';
    expect(parseXolos(html, LIGAMXF_SITES[14872]!.url)).toEqual([{ name: 'Roselord Borgella', url: 'https://xolos-media.t3.storageapi.dev/player/profile/f7f9.webp?X-Amz-Expires=21600&X-Amz-Signature=abc' }]);
  });
  it('Chivas: the background photo at its 512 px cut, the name from h4.name', () => {
    const html = `<a href="#" data-lightbox-url="https://www.chivasfemenil.mx/es/jugadores/detalle_lightbox/27" style="background-image: url(https://storage.chivasdecorazon.com.mx/2018/jugadores/list/27.jpg)">
      <div class="info"><div class="number">12</div><h4 class="name">
        Blanca Félix          </h4></div></a>`;
    expect(parseChivas(html, LIGAMXF_SITES[14876]!.url)).toEqual([{ name: 'Blanca Félix', url: 'https://storage.chivasdecorazon.com.mx/2018/jugadores/detalle/27.png' }]);
  });
  it('Rayadas: photo and name joined on the player page id, desktop and mobile copies counted once', () => {
    const block = `<a href="https://www.rayados.com/es/plantel/detalle_femenil/321" class="img"><img src="https://storage.rayados.com/jugadores/321_Godinez-D.png" alt=""/></a>
      <div class="stlPlantel2"><span><a href="https://www.rayados.com/es/plantel/detalle_femenil/321">Alejandría Godínez</a></span></div>`;
    expect(parseRayados(block + block.replace('class="img"', 'class="imgPlabtel"'), LIGAMXF_SITES[14879]!.url))
      .toEqual([{ name: 'Alejandría Godínez', url: 'https://storage.rayados.com/jugadores/321_Godinez-D.png' }]);
  });
  it('five clubs count as club pages; Pachuca is not read', () => {
    for (const id of [14884, 14868, 14872, 14876, 14879]) expect(hasClubPage(id)).toBe(true);
    expect(hasClubPage(14881)).toBe(false);
  });
});
