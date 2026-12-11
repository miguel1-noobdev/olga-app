// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';

const campaignDir = resolve('public/navidad');
const readCampaign = (name: string) => readFileSync(resolve(campaignDir, name), 'utf8');

// The entry/exit routing and motion behavior are exercised against a running Next server.
describe('Christmas campaign document', () => {
  it('offers the normal site before the journey without adding a shortcut to the gallery', () => {
    const html = readCampaign('index.html');
    const header = html.match(/<header\b[^>]*>.*?<\/header>/s)?.[0];

    expect(header).toContain('<a href="/?web=1">Ir a la web</a>');
    expect(html).not.toContain('Ir a las fotos');
    expect(html).toContain('Esta Navidad, regalá cuidado');
    expect(html).toContain('Ideas para tu cesta');
    expect(html).toContain('https://wa.me/34634442467');
    expect(html).toContain('tel:+34634442467');
  });

  it('offers the normal site alongside the existing contact actions at the end of the journey', () => {
    const html = readCampaign('index.html');
    const contact = html.match(/<section\b[^>]*\bid="contacto"[^>]*>.*?<\/section>/s)?.[0];

    expect(contact).toContain('<a class="button" href="/?web=1">Ir a la web</a>');
    expect(contact).toContain('<a class="button primary" href="https://wa.me/34634442467">Consultar por WhatsApp</a>');
    expect(contact).toContain('<a class="button" href="tel:+34634442467">Llamar a Olga</a>');
  });

  it('renders the original emojis in the campaign headings and closing copy', () => {
    const { document } = new Window();
    const template = document.createElement('template');
    template.innerHTML = readCampaign('index.html');
    const campaign = template.content;

    expect(campaign.querySelector('#titulo-taller')?.textContent).toBe('\u{1F33F} BOTÁNICAS ESENCIALES OB');
    expect(campaign.querySelector('#titulo-facial')?.textContent).toBe('\u{1F338} CUIDADO FACIAL');
    expect(campaign.querySelector('#titulo-capilar')?.textContent).toBe('\u{1F33F} CUIDADO CAPILAR');
    expect(campaign.querySelector('#titulo-corporal')?.textContent).toBe('\u{1F33C} CUIDADO CORPORAL');
    expect(campaign.querySelector('#titulo-jabones')?.textContent).toBe('\u{1F9FC} JABONES ARTESANALES');
    expect(campaign.querySelector('#titulo-otros')?.textContent).toBe('\u{1F49A} OTROS CUIDADOS');
    expect(campaign.querySelector('#titulo-cierre')?.textContent).toBe('\u2728 LO MÁS IMPORTANTE: CADA PERSONA ES DIFERENTE.');
    expect(Array.from(campaign.querySelectorAll('#cierre p'), (p) => p.textContent)).toContain(
      '\u{1F33F} Cosmética artesanal, elaborada con dedicación, ingredientes botánicos y mucho cariño.',
    );
  });

  it('ships exactly the media it references and leaves the video unloaded until motion is enabled', () => {
    const html = readCampaign('index.html');
    const css = readCampaign('campaign.css');
    const video = html.match(/<video\b[^>]*>/)?.[0];
    const referenced = [...new Set([...`${html}\n${css}`.matchAll(/\/navidad\/media\/([\w./-]+)/g)].map((match) => match[1]))];
    const shipped = (readdirSync(resolve(campaignDir, 'media'), { recursive: true }) as string[])
      .filter((name) => /\.(jpg|webp|mp4)$/.test(name));

    expect(video).toContain('data-src="/navidad/media/recorrido.mp4"');
    expect(video).toContain('poster="/navidad/media/entrada.jpg"');
    expect(video).not.toMatch(/\ssrc=/);
    expect(referenced.filter((name) => name.startsWith('fotos/'))).toHaveLength(6);
    expect(referenced).toHaveLength(10);
    expect(shipped.sort()).toEqual(referenced.sort());
  });

  it('leaves pages without the campaign markup alone if the script is loaded', () => {
    const document = { querySelector: () => null };
    expect(() => runInNewContext(readCampaign('campaign.js'), { document })).not.toThrow();
  });

  it('keeps progress finite when a short video has zero playable duration', () => {
    const listeners: Record<string, () => void> = {};
    const values: string[] = [];
    const nodes = [0, 100].map((top, index) => ({ dataset: { time: index ? 'end' : '0' }, getBoundingClientRect: () => ({ top }) }));
    const journey = { querySelectorAll: () => nodes, toggleAttribute: () => {} };
    const video = { duration: 1 / 24, readyState: 2, seeking: false, currentTime: 0, dataset: { src: '/video' }, addEventListener: (name: string, handler: () => void) => { listeners[name] = handler; } };
    const photo = { style: { setProperty: () => {} } };
    const ring = { children: [photo], childElementCount: 1, style: { setProperty: () => {} } };
    const track = { id: 'photos', querySelector: () => ring, scrollWidth: 100, clientWidth: 100, scrollLeft: 0, toggleAttribute: () => {}, addEventListener: () => {} };
    const dots = { children: [], childElementCount: 0, dataset: { positionLabel: 'Photo' }, replaceChildren: () => {} };
    const controls = { hidden: true };
    const elements: Record<string, unknown> = { '#visita': journey, '#recorrido': video, '#fotos-carrusel': track, '#puntos-fotos': dots, '#controles-fotos': controls };
    const document = { querySelector: (selector: string) => elements[selector], documentElement: { style: { setProperty: (_: string, value: string) => values.push(String(value)) } }, createElement: () => ({ setAttribute: () => {}, addEventListener: () => {} }) };
    runInNewContext(readCampaign('campaign.js'), { document, matchMedia: () => ({ matches: false, addEventListener: () => {} }), CSS: { supports: () => true }, addEventListener: () => {}, requestAnimationFrame: (fn: () => void) => fn(), scrollY: 0 });
    listeners.loadeddata();
    expect(values).toEqual(['0']);
  });
});
