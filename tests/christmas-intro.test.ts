// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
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

});
