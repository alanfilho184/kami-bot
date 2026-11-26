// Footer padrão dos embeds (src/resources/utils/embed-footer.ts).
// Mock do config para não depender do package.json/env no assert do texto.
jest.mock('../../src/configs/config', () => ({
    __esModule: true,
    default: { VERSION: '9.9.9', INSTANCE_NAME: 'sekai' }
}));

const { buildEmbedFooter } = require('../../src/resources/utils/embed-footer');

describe('buildEmbedFooter', () => {
    it('monta o formato ano © versão • instância', () => {
        const fixed = new Date('2026-03-05T12:34:56.000Z');

        expect(buildEmbedFooter(fixed)).toBe('2026 © Kami v9.9.9 • sekai');
    });

    it('usa o ano de Brasília na virada de ano', () => {
        // 2026-01-01T01:00:00Z ainda é 31/12/2025 em America/Sao_Paulo (UTC-3)
        const fixed = new Date('2026-01-01T01:00:00.000Z');

        expect(buildEmbedFooter(fixed)).toBe('2025 © Kami v9.9.9 • sekai');
    });

    it('sem argumento usa o instante atual', () => {
        const footer = buildEmbedFooter();

        expect(footer).toMatch(/^\d{4} © Kami v9\.9\.9 • sekai$/);
    });
});
