const { formatSectionChoice, formatAttributeChoice, truncateChoiceName } = require('../../../src/resources/utils/sheet-labels');

const LIMIT = 100;

describe('sheet-labels', () => {
    describe('formatSectionChoice', () => {
        it('mantém o nome quando a seção é padrão', () => {
            expect(formatSectionChoice('Atributos', 0)).toBe('Atributos');
        });

        it('marca seção especial como somente site', () => {
            expect(formatSectionChoice('Tabela', 5)).toBe('Tabela | Somente site');
        });

        it('trunca nome longo mantendo o sufixo e dentro de 100 caracteres', () => {
            const name = 'S'.repeat(90);
            const label = formatSectionChoice(name, 5);

            expect(label.length).toBeLessThanOrEqual(LIMIT);
            expect(label.endsWith('… | Somente site')).toBe(true);
            expect(label.startsWith('S')).toBe(true);
        });

        it('omite a escolha quando o value cru passa de 100 caracteres', () => {
            expect(formatSectionChoice('S'.repeat(LIMIT), 0)).toBe('S'.repeat(LIMIT));
            expect(formatSectionChoice('S'.repeat(LIMIT + 1), 0)).toBeNull();
            expect(formatSectionChoice('S'.repeat(200), 5)).toBeNull();
        });
    });

    describe('formatAttributeChoice', () => {
        it('mostra tipo e marca status/tabela como somente site', () => {
            expect(formatAttributeChoice('Força', 0)).toBe('Força | Texto');
            expect(formatAttributeChoice('Vida', 5)).toBe('Vida | Status | Somente site');
            expect(formatAttributeChoice('Tabela', 6)).toBe('Tabela | Tabela | Somente site');
        });

        it('trunca nome longo mantendo tipo e aviso dentro de 100 caracteres', () => {
            const name = 'A'.repeat(80);
            const label = formatAttributeChoice(name, 5);

            expect(label.length).toBeLessThanOrEqual(LIMIT);
            expect(label.endsWith('… | Status | Somente site')).toBe(true);
            expect(label.startsWith('A')).toBe(true);
        });

        it('omite a escolha quando o value cru passa de 100 caracteres', () => {
            expect(formatAttributeChoice('A'.repeat(LIMIT + 1), 0)).toBeNull();
            expect(formatAttributeChoice('A'.repeat(200), 0)).toBeNull();

            // Value com exatamente 100 ainda é aceito; o nome exibido é truncado.
            const label = formatAttributeChoice('A'.repeat(LIMIT), 0);
            expect(label.length).toBeLessThanOrEqual(LIMIT);
            expect(label.endsWith('… | Texto')).toBe(true);
        });
    });

    describe('truncateChoiceName', () => {
        it('mantém nomes curtos intactos', () => {
            expect(truncateChoiceName('Fim: 3')).toBe('Fim: 3');
        });

        it('trunca nomes longos em 100 caracteres com …', () => {
            const name = `Antes: ${'A'.repeat(95)} | 0`;
            const truncated = truncateChoiceName(name);

            expect(truncated.length).toBeLessThanOrEqual(LIMIT);
            expect(truncated.endsWith('…')).toBe(true);
        });
    });
});
