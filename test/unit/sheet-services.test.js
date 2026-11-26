// Testes unitários de SheetServices (lógica pura; db mockado por segurança,
// mas validate*/hash não tocam o banco).
// Mocks em test/mocks/{rest,database}.ts.
jest.mock('../../src/configs/rest', () => require('../mocks/rest'));
jest.mock('../../src/configs/database', () => require('../mocks/database'));

const SheetServices = require('../../src/services/sheet.services').default;
const { Attribute_Type } = require('../../src/types/enums');

beforeEach(() => {
    SheetServices.textRegex.lastIndex = 0;
    SheetServices.numberRegex.lastIndex = 0;
    SheetServices.positiveNumberRegex.lastIndex = 0;
    SheetServices.imageRegex.lastIndex = 0;
});

const baseSheet = () => ({
    id: 10,
    user_id: 1,
    sheet_name: 'Test Sheet',
    sheet_password: 'secret',
    is_public: true,
    legacy: false,
    last_use: new Date(),
    attributes: {
        sections: [
            {
                name: 'Atributos',
                position: 0,
                type: 0,
                attributes: [{ name: 'Força', value: '10', position: 0, type: Attribute_Type.TEXT }]
            }
        ]
    }
});

describe('prepareNewSheet', () => {
    it('cria ficha vazia com senha aleatoria', () => {
        const sheet = SheetServices.prepareNewSheet('Nova', 1);
        expect(sheet.sheet_name).toBe('Nova');
        expect(sheet.user_id).toBe(1);
        expect(sheet.sheet_password).toMatch(/^[a-z0-9]{8}$/);
        expect(sheet.attributes).toEqual({ sections: [] });

        const generated = new Set(
            Array.from({ length: 20 }, () => SheetServices.prepareNewSheet('Nova', 1).sheet_password)
        );
        expect(generated.size).toBeGreaterThan(1);
    });

    it('senha não depende de Math.random e tem sempre 8 caracteres', () => {
        const spy = jest.spyOn(Math, 'random').mockReturnValue(0);

        try {
            expect(SheetServices.prepareNewSheet('Nova', 1).sheet_password).toMatch(/^[a-z0-9]{8}$/);
        } finally {
            spy.mockRestore();
        }
    });
});

describe('validateModification TEXT', () => {
    it('adiciona atributo em secao nova', async () => {
        const sheet = baseSheet();
        sheet.attributes = { sections: [] };

        const result = await SheetServices.validateModification(
            sheet,
            Attribute_Type.TEXT,
            'Nova Seção',
            'Agilidade',
            'rápido'
        );

        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections).toHaveLength(1);
        expect(result.attributes.sections[0].attributes[0]).toEqual(
            expect.objectContaining({ name: 'Agilidade', value: 'rápido' })
        );
    });

    it('valor vazio retorna erro value-size', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.TEXT,
            'Atributos',
            'Força',
            ''
        );

        expect(Array.isArray(result)).toBe(true);
        expect(result).toEqual(expect.arrayContaining([{ field: 'value', code: 'value-size' }]));
    });

    it.each([
        ['nome de atributo vazio', 'Atributos', '', 'ok', { field: 'attribute', code: 'name-size' }],
        [
            'nome de atributo invalido (SQL)',
            'Atributos',
            'select * from users',
            'ok',
            { field: 'attribute', code: 'name-invalid' }
        ],
        ['valor longo demais', 'Atributos', 'Força', 'x'.repeat(1025), { field: 'value', code: 'value-size' }],
        [
            'valor invalido (SQL)',
            'Atributos',
            'Força',
            'select * from users',
            { field: 'value', code: 'value-invalid' }
        ],
        ['secao vazia', '', 'Força', 'ok', { field: 'section', code: 'section-size' }],
        ['secao invalida (SQL)', 'select * from users', 'Força', 'ok', { field: 'section', code: 'section-invalid' }]
    ])('TEXT: %s', async (_title, section, attribute, value, expected) => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.TEXT,
            section,
            attribute,
            value
        );

        expect(Array.isArray(result)).toBe(true);
        expect(result).toEqual(expect.arrayContaining([expected]));
    });

    it('TEXT: atualiza valor de atributo existente', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.TEXT,
            'Atributos',
            'Força',
            '12'
        );

        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections[0].attributes[0].value).toBe('12');
    });

    it('TEXT: criar atributo novo sempre faz append no fim', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.TEXT,
            'Atributos',
            'Destreza',
            '8'
        );

        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections[0].attributes).toHaveLength(2);
        expect(result.attributes.sections[0].attributes[1]).toEqual(
            expect.objectContaining({ name: 'Destreza', position: 1 })
        );
    });

    it('TEXT: posicao extra de cache antigo é ignorada no append', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.TEXT,
            'Atributos',
            'Destreza',
            '8',
            0
        );

        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections[0].attributes).toHaveLength(2);
        expect(result.attributes.sections[0].attributes[1]).toEqual(
            expect.objectContaining({ name: 'Destreza', position: 1 })
        );
    });

    // Regressão: o índice da seção era `section.position`, que pode divergir do
    // índice real do array e sobrescrevia outra seção (perdendo atributos).
    const divergentSectionsSheet = () => {
        const sheet = baseSheet();
        sheet.attributes.sections = [
            {
                name: 'Atributos',
                position: 5,
                type: 0,
                attributes: [{ name: 'Força', value: '10', position: 0, type: Attribute_Type.TEXT }]
            },
            {
                name: 'Perícias',
                position: 1,
                type: 0,
                attributes: [{ name: 'Furtividade', value: '3', position: 0, type: Attribute_Type.TEXT }]
            }
        ];
        return sheet;
    };

    it('TEXT: edita usando o índice real da seção quando position diverge', async () => {
        const result = await SheetServices.validateModification(
            divergentSectionsSheet(),
            Attribute_Type.TEXT,
            'Atributos',
            'Força',
            '12'
        );

        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections).toHaveLength(2);
        expect(result.attributes.sections[0].name).toBe('Atributos');
        expect(result.attributes.sections[0].attributes[0].value).toBe('12');
        expect(result.attributes.sections[1].name).toBe('Perícias');
        expect(result.attributes.sections[1].attributes[0].value).toBe('3');
    });

    it('TEXT: cria atributo usando o índice real da seção quando position diverge', async () => {
        const result = await SheetServices.validateModification(
            divergentSectionsSheet(),
            Attribute_Type.TEXT,
            'Atributos',
            'Destreza',
            '8'
        );

        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections).toHaveLength(2);
        expect(result.attributes.sections[0].attributes.map(a => a.name)).toEqual(['Força', 'Destreza']);
        expect(result.attributes.sections[0].attributes.map(a => a.position)).toEqual([0, 1]);
        expect(result.attributes.sections[1].name).toBe('Perícias');
        expect(result.attributes.sections[1].attributes.map(a => a.name)).toEqual(['Furtividade']);
    });

    it('TEXT: cria seção nova no fim quando positions existentes divergem', async () => {
        const result = await SheetServices.validateModification(
            divergentSectionsSheet(),
            Attribute_Type.TEXT,
            'Nova Seção',
            'Agilidade',
            'rápido'
        );

        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections).toHaveLength(3);
        expect(result.attributes.sections[0].name).toBe('Atributos');
        expect(result.attributes.sections[1].name).toBe('Perícias');
        expect(result.attributes.sections[2]).toEqual(
            expect.objectContaining({ name: 'Nova Seção', position: 2 })
        );
        expect(result.attributes.sections[2].attributes[0]).toEqual(
            expect.objectContaining({ name: 'Agilidade', value: 'rápido', position: 0 })
        );
    });

    it('tipo de atributo invalido retorna erro', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            99,
            'Atributos',
            'Força',
            'ok'
        );

        expect(result).toEqual([{ field: 'attribute_type', code: 'invalid' }]);
    });
});

describe('validateModification NUMBER', () => {
    it.each([
        ['inteiro', '42', '42'],
        ['negativo', '-3', '-3'],
        ['decimal com ponto', '1.5', '1.5'],
        ['decimal com virgula', '1,5', '1.5'],
        ['com espacos nas pontas', ' 7 ', '7']
    ])('numero valido (%s) e salvo como string', async (_title, input, expected) => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.NUMBER,
            'Atributos',
            'Força',
            input
        );

        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections[0].attributes[0].value).toBe(expected);
    });

    it.each([
        ['texto', 'abc'],
        ['dois pontos decimais', '1.2.3'],
        ['virgula duplicada', '1,,5'],
        ['notacao cientifica', '1e3'],
        ['apenas sinal', '-']
    ])('numero invalido (%s) retorna value-invalid', async (_title, input) => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.NUMBER,
            'Atributos',
            'Força',
            input
        );

        expect(Array.isArray(result)).toBe(true);
        expect(result).toEqual(expect.arrayContaining([{ field: 'value', code: 'value-invalid' }]));
    });

    it('valor vazio retorna value-size', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.NUMBER,
            'Atributos',
            'Força',
            '   '
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'value', code: 'value-size' }]));
    });

    it('nome vazio retorna name-size', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.NUMBER,
            'Atributos',
            '',
            'abc'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'name-size' }]));
    });

    it.each([
        [
            'nome invalido (SQL)',
            'Atributos',
            'select * from users',
            'abc',
            { field: 'attribute', code: 'name-invalid' }
        ],
        ['valor longo demais', 'Atributos', 'Força', 'x'.repeat(1025), { field: 'value', code: 'value-size' }],
        ['secao vazia', '', 'Força', 'abc', { field: 'section', code: 'section-size' }],
        ['secao invalida (SQL)', 'select * from users', 'Força', 'abc', { field: 'section', code: 'section-invalid' }]
    ])('NUMBER: %s', async (_title, section, attribute, value, expected) => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.NUMBER,
            section,
            attribute,
            value
        );

        expect(result).toEqual(expect.arrayContaining([expected]));
    });

    it('NUMBER: editar atributo existente preserva o tipo', async () => {
        const sheet = baseSheet();
        sheet.attributes.sections[0].attributes[0].type = Attribute_Type.NUMBER;

        const result = await SheetServices.validateModification(
            sheet,
            Attribute_Type.NUMBER,
            'Atributos',
            'Força',
            '1,5'
        );

        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections[0].attributes[0]).toEqual(
            expect.objectContaining({ type: Attribute_Type.NUMBER, value: '1.5' })
        );
    });
});

describe('validateModification IMAGE', () => {
    it('url valida passa', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.IMAGE,
            'Atributos',
            'Retrato',
            'https://exemplo.com/foto.png'
        );

        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections[0].attributes.find(a => a.name === 'Retrato')).toBeDefined();
    });

    it('url invalida retorna value-invalid', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.IMAGE,
            'Atributos',
            'Retrato',
            'nao-eh-url'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'value', code: 'value-invalid' }]));
    });

    it('nome vazio retorna name-size', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.IMAGE,
            'Atributos',
            '',
            'https://exemplo.com/foto.png'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'name-size' }]));
    });

    it.each([
        [
            'nome invalido (SQL)',
            'Atributos',
            'select * from users',
            'https://exemplo.com/foto.png',
            { field: 'attribute', code: 'name-invalid' }
        ],
        [
            'valor longo demais',
            'Atributos',
            'Retrato',
            `https://exemplo.com/${'x'.repeat(1025)}.png`,
            { field: 'value', code: 'value-size' }
        ],
        ['secao vazia', '', 'Retrato', 'https://exemplo.com/foto.png', { field: 'section', code: 'section-size' }],
        [
            'secao invalida (SQL)',
            'select * from users',
            'Retrato',
            'https://exemplo.com/foto.png',
            { field: 'section', code: 'section-invalid' }
        ]
    ])('IMAGE: %s', async (_title, section, attribute, value, expected) => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.IMAGE,
            section,
            attribute,
            value
        );

        expect(result).toEqual(expect.arrayContaining([expected]));
    });

});

describe('validateModification LIST/BAR', () => {
    it('LIST add acrescenta item', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.LIST,
            'Atributos',
            'Inventário',
            'add: 2 | Poção'
        );

        expect(Array.isArray(result)).toBe(false);
        const attr = result.attributes.sections[0].attributes.find(a => a.name === 'Inventário');
        expect(attr).toBeDefined();
        expect(JSON.stringify(attr.value)).toContain('Poção');
    });

    it('BAR mod define actual/max', async () => {
        const sheet = baseSheet();
        sheet.attributes.sections[0].attributes.push({
            name: 'Vida',
            value: { actual: 10, max: 20, min: 0, step: 1 },
            position: 1,
            type: Attribute_Type.BAR
        });

        const result = await SheetServices.validateModification(
            sheet,
            Attribute_Type.BAR,
            'Atributos',
            'Vida',
            '15/20'
        );

        expect(Array.isArray(result)).toBe(false);
        const attr = result.attributes.sections[0].attributes.find(a => a.name === 'Vida');
        expect(attr.value).toEqual(expect.objectContaining({ actual: 15, max: 20 }));
    });

    const listSheet = () => {
        const sheet = baseSheet();
        sheet.attributes.sections[0].attributes.push({
            name: 'Inventário',
            value: { items: [{ name: 'Poção', quantity: 2 }] },
            position: 1,
            type: Attribute_Type.LIST
        });
        return sheet;
    };

    const barSheet = () => {
        const sheet = baseSheet();
        sheet.attributes.sections[0].attributes.push({
            name: 'Vida',
            value: { actual: 10, max: 20, min: 0, step: 1 },
            position: 1,
            type: Attribute_Type.BAR
        });
        return sheet;
    };

    it('LIST del remove item existente', async () => {
        const result = await SheetServices.validateModification(
            listSheet(),
            Attribute_Type.LIST,
            'Atributos',
            'Inventário',
            'del: Poção'
        );

        expect(Array.isArray(result)).toBe(false);
        const attr = result.attributes.sections[0].attributes.find(a => a.name === 'Inventário');
        expect(JSON.stringify(attr.value)).not.toContain('Poção');
    });

    it('LIST mod edita item existente', async () => {
        const result = await SheetServices.validateModification(
            listSheet(),
            Attribute_Type.LIST,
            'Atributos',
            'Inventário',
            'mod item 1: 5 | Elixir'
        );

        expect(Array.isArray(result)).toBe(false);
        const attr = result.attributes.sections[0].attributes.find(a => a.name === 'Inventário');
        expect(JSON.stringify(attr.value)).toContain('Elixir');
    });

    it('LIST add em secao nova cria secao e atributo', async () => {
        const sheet = baseSheet();
        sheet.attributes = { sections: [] };

        const result = await SheetServices.validateModification(
            sheet,
            Attribute_Type.LIST,
            'Mochila',
            'Itens',
            'add: 1 | Corda'
        );

        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections[0].name).toBe('Mochila');
        expect(JSON.stringify(result.attributes.sections[0].attributes)).toContain('Corda');
    });

    it('LIST com quantidade gigante retorna quantity-size', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.LIST,
            'Atributos',
            'Inventário',
            `add: ${'9'.repeat(33)} | Poção`
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'value', code: 'quantity-size' }]));
    });

    it('LIST com nome vazio retorna name-size', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.LIST,
            'Atributos',
            '',
            'add: 1 | Poção'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'name-size' }]));
    });

    it.each([
        [
            'nome invalido (SQL)',
            'Atributos',
            'select * from users',
            'add: 1 | Poção',
            { field: 'attribute', code: 'name-invalid' }
        ],
        [
            'valor longo demais',
            'Atributos',
            'Inventário',
            `add: 1 | ${'x'.repeat(1025)}`,
            { field: 'value', code: 'value-size' }
        ],
        ['secao vazia', '', 'Inventário', 'add: 1 | Poção', { field: 'section', code: 'section-size' }],
        [
            'secao invalida (SQL)',
            'select * from users',
            'Inventário',
            'add: 1 | Poção',
            { field: 'section', code: 'section-invalid' }
        ]
    ])('LIST validacoes de campo: %s', async (_title, section, attribute, value, expected) => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.LIST,
            section,
            attribute,
            value
        );

        expect(result).toEqual(expect.arrayContaining([expected]));
    });

    it('LIST com valor invalido (SQL) retorna value-invalid', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.LIST,
            'Atributos',
            'Inventário',
            'add: 1 | select * from users'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'value', code: 'value-invalid' }]));
    });

    it.each([
        ['add sem separador de item', 'add: 1 Poção'],
        ['add com quantidade vazia', 'add: | Poção'],
        ['add com quantidade nao numerica', 'add: x | Poção'],
        ['add com quantidade decimal', 'add: 2.5 | Poção'],
        ['add com quantidade decimal com virgula', 'add: 2,5 | Poção'],
        ['add com quantidade decimal inteira', 'add: 2.0 | Poção'],
        ['add com quantidade em notacao cientifica', 'add: 1e1 | Poção'],
        ['add sem item', 'add: 1 |'],
        ['del sem item', 'del:'],
        ['del sem dois-pontos', 'del Poção'],
        ['mod sem indice', 'mod item: 2 | Elixir'],
        ['mod sem quantidade', 'mod item 1: | Elixir'],
        ['mod sem item', 'mod item 1: 2 |'],
        ['acao desconhecida', 'xyz: 1 | Poção']
    ])('LIST malformado (%s) retorna value-invalid sem throw', async (_title, value) => {
        const result = await SheetServices.validateModification(
            listSheet(),
            Attribute_Type.LIST,
            'Atributos',
            'Inventário',
            value
        );

        expect(Array.isArray(result)).toBe(true);
        expect(result).toEqual(expect.arrayContaining([{ field: 'value', code: 'value-invalid' }]));
    });

    it('LIST add em atributo LIST existente acrescenta', async () => {
        const result = await SheetServices.validateModification(
            listSheet(),
            Attribute_Type.LIST,
            'Atributos',
            'Inventário',
            'add: 1 | Corda'
        );

        expect(Array.isArray(result)).toBe(false);
        const attr = result.attributes.sections[0].attributes.find(a => a.name === 'Inventário');
        const items = attr.value.items;
        expect(items).toHaveLength(2);
        expect(items[1].name).toBe('Corda');
    });

    it('LIST add em atributo TEXT retorna type-mismatch (tipo não é trocado)', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.LIST,
            'Atributos',
            'Força',
            'add: 1 | Forte'
        );

        expect(Array.isArray(result)).toBe(true);
        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'type-mismatch' }]));
    });

    it('LIST add em atributo LIST com valor bruto recria a lista', async () => {
        const sheet = baseSheet();
        sheet.attributes.sections[0].attributes.push({
            name: 'Inventário',
            value: 'texto-solto',
            position: 1,
            type: Attribute_Type.LIST
        });

        const result = await SheetServices.validateModification(
            sheet,
            Attribute_Type.LIST,
            'Atributos',
            'Inventário',
            'add: 1 | Corda'
        );

        expect(Array.isArray(result)).toBe(false);
        const attr = result.attributes.sections[0].attributes.find(a => a.name === 'Inventário');
        const items = attr.value.items;
        expect(items).toEqual([{ name: 'Corda', quantity: '1' }]);
    });

    it('LIST del em secao inexistente cria a secao (quirk: sem else)', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.LIST,
            'Inexistente',
            'Inventário',
            'del: Poção'
        );

        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections.find(s => s.name === 'Inexistente')).toBeDefined();
    });

    it('LIST del em atributo TEXT retorna type-mismatch', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.LIST,
            'Atributos',
            'Força',
            'del: 10'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'type-mismatch' }]));
    });

    it('LIST mod em atributo TEXT retorna type-mismatch', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.LIST,
            'Atributos',
            'Força',
            'mod item 1: 2 | Forte'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'type-mismatch' }]));
    });

    it('BAR add (+) soma no actual', async () => {
        const result = await SheetServices.validateModification(
            barSheet(),
            Attribute_Type.BAR,
            'Atributos',
            'Vida',
            '+3'
        );

        expect(Array.isArray(result)).toBe(false);
        const attr = result.attributes.sections[0].attributes.find(a => a.name === 'Vida');
        expect(attr.value).toEqual(expect.objectContaining({ actual: 13 }));
    });

    it('BAR sub (-) subtrai do actual', async () => {
        const result = await SheetServices.validateModification(
            barSheet(),
            Attribute_Type.BAR,
            'Atributos',
            'Vida',
            '-4'
        );

        expect(Array.isArray(result)).toBe(false);
        const attr = result.attributes.sections[0].attributes.find(a => a.name === 'Vida');
        expect(attr.value).toEqual(expect.objectContaining({ actual: 6 }));
    });

    it('BAR add em secao inexistente cria a secao com valor bruto (quirk: sem else)', async () => {
        const result = await SheetServices.validateModification(
            barSheet(),
            Attribute_Type.BAR,
            'Inexistente',
            'Vida',
            '+3'
        );

        expect(Array.isArray(result)).toBe(false);
        const section = result.attributes.sections.find(s => s.name === 'Inexistente');
        expect(section).toBeDefined();
    });

    it('BAR add em atributo inexistente retorna attribute-not-found', async () => {
        const result = await SheetServices.validateModification(
            barSheet(),
            Attribute_Type.BAR,
            'Atributos',
            'Inexistente',
            '+3'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'attribute-not-found' }]));
    });

    it('BAR add em atributo de outro tipo retorna type-mismatch', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.BAR,
            'Atributos',
            'Força',
            '+3'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'type-mismatch' }]));
    });

    it('BAR com nome vazio retorna name-size', async () => {
        const result = await SheetServices.validateModification(
            barSheet(),
            Attribute_Type.BAR,
            'Atributos',
            '',
            '+3'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'name-size' }]));
    });

    it('BAR com valor invalido (SQL) retorna value-invalid', async () => {
        const result = await SheetServices.validateModification(
            barSheet(),
            Attribute_Type.BAR,
            'Atributos',
            'Vida',
            'select * from users'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'value', code: 'value-invalid' }]));
    });

    it.each([
        ['texto livre', 'abc'],
        ['mais sem numero', '+abc'],
        ['menos sem numero', '-abc'],
        ['barra sem maximo', '10/'],
        ['barra sem minimo', '/100'],
        ['barra com texto', '10/abc'],
        ['numero solto', '10']
    ])('BAR malformado (%s) retorna value-invalid sem throw', async (_title, value) => {
        const result = await SheetServices.validateModification(
            barSheet(),
            Attribute_Type.BAR,
            'Atributos',
            'Vida',
            value
        );

        expect(Array.isArray(result)).toBe(true);
        expect(result).toEqual(expect.arrayContaining([{ field: 'value', code: 'value-invalid' }]));
    });

    it('BAR aceita decimal com virgula em N/M', async () => {
        const result = await SheetServices.validateModification(
            barSheet(),
            Attribute_Type.BAR,
            'Atributos',
            'Vida',
            '10,5/20,5'
        );

        expect(Array.isArray(result)).toBe(false);
        const attr = result.attributes.sections[0].attributes.find(a => a.name === 'Vida');
        expect(attr.value).toEqual(expect.objectContaining({ actual: 10.5, max: 20.5 }));
    });

    it('BAR +N aceita decimal com virgula', async () => {
        const result = await SheetServices.validateModification(
            barSheet(),
            Attribute_Type.BAR,
            'Atributos',
            'Vida',
            '+2,5'
        );

        expect(Array.isArray(result)).toBe(false);
        const attr = result.attributes.sections[0].attributes.find(a => a.name === 'Vida');
        expect(attr.value).toEqual(expect.objectContaining({ actual: 12.5 }));
    });

    it('BAR add em atributo sem valor retorna type-mismatch', async () => {
        const sheet = baseSheet();
        sheet.attributes.sections[0].attributes.push({
            name: 'Mana',
            value: null,
            position: 1,
            type: Attribute_Type.BAR
        });

        const result = await SheetServices.validateModification(
            sheet,
            Attribute_Type.BAR,
            'Atributos',
            'Mana',
            '+3'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'type-mismatch' }]));
    });

    it('BAR sub em atributo sem valor retorna attribute-not-found', async () => {
        const sheet = baseSheet();
        sheet.attributes.sections[0].attributes.push({
            name: 'Mana',
            value: null,
            position: 1,
            type: Attribute_Type.BAR
        });

        const result = await SheetServices.validateModification(
            sheet,
            Attribute_Type.BAR,
            'Atributos',
            'Mana',
            '-3'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'attribute-not-found' }]));
    });

    it('BAR mod em atributo TEXT retorna type-mismatch', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.BAR,
            'Atributos',
            'Força',
            '10/20'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'type-mismatch' }]));
    });

    it.each([
        ['nome invalido (SQL)', 'Atributos', 'select * from users', '+3', { field: 'attribute', code: 'name-invalid' }],
        ['valor longo demais', 'Atributos', 'Vida', `+${'1'.repeat(1025)}`, { field: 'value', code: 'value-size' }],
        ['secao vazia', '', 'Vida', '+3', { field: 'section', code: 'section-size' }],
        ['secao invalida (SQL)', 'select * from users', 'Vida', '+3', { field: 'section', code: 'section-invalid' }]
    ])('BAR validacoes de campo: %s', async (_title, section, attribute, value, expected) => {
        const result = await SheetServices.validateModification(
            barSheet(),
            Attribute_Type.BAR,
            section,
            attribute,
            value
        );

        expect(result).toEqual(expect.arrayContaining([expected]));
    });

    it('BAR sub em atributo TEXT retorna type-mismatch', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.BAR,
            'Atributos',
            'Força',
            '-3'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'type-mismatch' }]));
    });

    it('BAR sub em atributo inexistente retorna attribute-not-found', async () => {
        const result = await SheetServices.validateModification(
            barSheet(),
            Attribute_Type.BAR,
            'Atributos',
            'Inexistente',
            '-3'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'attribute-not-found' }]));
    });

    it('BAR mod em atributo inexistente retorna attribute-not-found', async () => {
        const result = await SheetServices.validateModification(
            barSheet(),
            Attribute_Type.BAR,
            'Atributos',
            'Inexistente',
            '10/20'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'attribute-not-found' }]));
    });

    it('BAR mod em atributo sem valor cria a barra', async () => {
        const sheet = baseSheet();
        sheet.attributes.sections[0].attributes.push({
            name: 'Mana',
            value: null,
            position: 1,
            type: Attribute_Type.BAR
        });

        const result = await SheetServices.validateModification(
            sheet,
            Attribute_Type.BAR,
            'Atributos',
            'Mana',
            '10/20'
        );

        expect(Array.isArray(result)).toBe(false);
        const attr = result.attributes.sections[0].attributes.find(a => a.name === 'Mana');
        expect(attr.value).toEqual(expect.objectContaining({ actual: 10, max: 20 }));
    });

    it.each([
        ['texto legado', 'legado'],
        ['numero primitivo', 7]
    ])('BAR mod em valor primitivo (%s) retorna type-mismatch sem throw', async (_title, rawValue) => {
        const sheet = baseSheet();
        sheet.attributes.sections[0].attributes.push({
            name: 'Mana',
            value: rawValue,
            position: 1,
            type: Attribute_Type.BAR
        });

        const result = await SheetServices.validateModification(
            sheet,
            Attribute_Type.BAR,
            'Atributos',
            'Mana',
            '10/20'
        );

        expect(Array.isArray(result)).toBe(true);
        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'type-mismatch' }]));
    });

    it('editar existente mantém a posição atual', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.TEXT,
            'Atributos',
            'Força',
            '12'
        );

        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections[0].attributes).toHaveLength(1);
        expect(result.attributes.sections[0].attributes[0].position).toBe(0);
    });

    it('preserva o tipo do atributo ao editar (nunca troca)', async () => {
        const result = await SheetServices.validateModification(
            baseSheet(),
            Attribute_Type.TEXT,
            'Atributos',
            'Força',
            'https://exemplo.com/foto.png'
        );

        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections[0].attributes[0].type).toBe(Attribute_Type.TEXT);
    });
});

describe('validateDeleteSection / validateDeleteAttribute', () => {
    it('remove secao existente', async () => {
        const result = await SheetServices.validateDeleteSection(baseSheet(), 'Atributos');
        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections).toHaveLength(0);
    });

    it('secao inexistente retorna section-not-found', async () => {
        const result = await SheetServices.validateDeleteSection(baseSheet(), 'Nada');
        expect(result).toEqual([{ field: 'section', code: 'section-not-found' }]);
    });

    it('remover uma de duas secoes reposiciona a restante', async () => {
        const sheet = baseSheet();
        sheet.attributes.sections.push({
            name: 'Perícias',
            position: 5,
            type: 0,
            attributes: [{ name: 'Furtividade', value: '3', position: 7, type: Attribute_Type.TEXT }]
        });

        const result = await SheetServices.validateDeleteSection(sheet, 'Atributos');
        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections).toHaveLength(1);
        expect(result.attributes.sections[0]).toEqual(expect.objectContaining({ name: 'Perícias', position: 0 }));
        expect(result.attributes.sections[0].attributes[0].position).toBe(0);
    });

    it('remove atributo existente e reordena posicoes', async () => {
        const sheet = baseSheet();
        sheet.attributes.sections[0].attributes.push({
            name: 'Destreza',
            value: '8',
            position: 1,
            type: Attribute_Type.TEXT
        });

        const result = await SheetServices.validateDeleteAttribute(sheet, 'Atributos', 'Força');
        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections[0].attributes).toHaveLength(1);
        expect(result.attributes.sections[0].attributes[0]).toEqual(
            expect.objectContaining({ name: 'Destreza', position: 0 })
        );
    });

    it('secao inexistente retorna section-not-found', async () => {
        const result = await SheetServices.validateDeleteAttribute(baseSheet(), 'Inexistente', 'Força');
        expect(result).toEqual([{ field: 'section', code: 'section-not-found' }]);
    });

    it('atributo inexistente retorna attribute-not-found', async () => {
        const result = await SheetServices.validateDeleteAttribute(baseSheet(), 'Atributos', 'Inexistente');
        expect(result).toEqual([{ field: 'attribute', code: 'attribute-not-found' }]);
    });

    it('converte ficha legacy antes de deletar', async () => {
        const sheet = baseSheet();
        sheet.legacy = true;
        sheet.attributes = { Força: '10' };

        const result = await SheetServices.validateDeleteAttribute(sheet, 'Info 1', 'Força');
        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections[0].attributes).toHaveLength(0);
    });
});

describe('validateMoveAttribute', () => {
    const multiSheet = () => {
        const sheet = baseSheet();
        sheet.attributes.sections[0].attributes = [
            { name: 'Força', value: '10', position: 0, type: Attribute_Type.TEXT },
            { name: 'Destreza', value: '8', position: 1, type: Attribute_Type.NUMBER },
            { name: 'Constituição', value: '6', position: 2, type: Attribute_Type.TEXT }
        ];
        return sheet;
    };

    const sectionByName = (sheet, name) => sheet.attributes.sections.find(s => s.name === name);
    const names = section => section.attributes.map(a => a.name);
    const positions = section => section.attributes.map(a => a.position);

    it('intra: move para a posição 1 e reindexa 0..n-1', async () => {
        const result = await SheetServices.validateMoveAttribute(multiSheet(), 'Atributos', 'Constituição', '1');

        expect(Array.isArray(result)).toBe(false);
        const section = result.attributes.sections[0];
        expect(names(section)).toEqual(['Constituição', 'Força', 'Destreza']);
        expect(positions(section)).toEqual([0, 1, 2]);
    });

    it('intra: move para o meio (2 = segundo)', async () => {
        const result = await SheetServices.validateMoveAttribute(multiSheet(), 'Atributos', 'Força', 2);

        expect(Array.isArray(result)).toBe(false);
        const section = result.attributes.sections[0];
        expect(names(section)).toEqual(['Destreza', 'Força', 'Constituição']);
        expect(positions(section)).toEqual([0, 1, 2]);
    });

    it('intra: move para o fim com position == n (1-based)', async () => {
        const result = await SheetServices.validateMoveAttribute(multiSheet(), 'Atributos', 'Força', 3);

        expect(Array.isArray(result)).toBe(false);
        const section = result.attributes.sections[0];
        expect(names(section)).toEqual(['Destreza', 'Constituição', 'Força']);
        expect(positions(section)).toEqual([0, 1, 2]);
    });

    it('intra: mover para a própria posição é sucesso sem mudança', async () => {
        const sheet = multiSheet();
        const lastUse = sheet.last_use;

        const result = await SheetServices.validateMoveAttribute(sheet, 'Atributos', 'Destreza', '2');

        expect(Array.isArray(result)).toBe(false);
        const section = result.attributes.sections[0];
        expect(names(section)).toEqual(['Força', 'Destreza', 'Constituição']);
        expect(positions(section)).toEqual([0, 1, 2]);
        expect(result.last_use).toBe(lastUse);
    });

    it('intra: aceita espaços em volta da posição (trim)', async () => {
        const result = await SheetServices.validateMoveAttribute(multiSheet(), 'Atributos', 'Constituição', ' 1 ');

        expect(Array.isArray(result)).toBe(false);
        expect(names(result.attributes.sections[0])).toEqual(['Constituição', 'Força', 'Destreza']);
    });

    it('intra: position acima de n retorna position-invalid', async () => {
        const result = await SheetServices.validateMoveAttribute(multiSheet(), 'Atributos', 'Força', 4);

        expect(result).toEqual([{ field: 'position', code: 'position-invalid' }]);
    });

    it.each([
        ['zero nu', 0],
        ['zero string', '0'],
        ['negativo', -1],
        ['decimal', '1.5'],
        ['decimal com zero', '1.0'],
        ['notação científica', '1e1'],
        ['sinal de mais', '+1'],
        ['texto', 'abc'],
        ['vazio', ''],
        ['NaN', Number.NaN]
    ])('intra: position %s retorna position-invalid', async (_title, position) => {
        const result = await SheetServices.validateMoveAttribute(multiSheet(), 'Atributos', 'Força', position);

        expect(result).toEqual([{ field: 'position', code: 'position-invalid' }]);
    });

    it('inter: move para a posição 1 do destino e reindexa as duas', async () => {
        const sheet = multiSheet();
        sheet.attributes.sections.push({
            name: 'Perícias',
            position: 1,
            type: 0,
            attributes: [{ name: 'Furtividade', value: '3', position: 0, type: Attribute_Type.TEXT }]
        });

        const result = await SheetServices.validateMoveAttribute(sheet, 'Atributos', 'Destreza', '1', 'Perícias');

        expect(Array.isArray(result)).toBe(false);
        expect(names(sectionByName(result, 'Atributos'))).toEqual(['Força', 'Constituição']);
        expect(positions(sectionByName(result, 'Atributos'))).toEqual([0, 1]);

        const dest = sectionByName(result, 'Perícias');
        expect(names(dest)).toEqual(['Destreza', 'Furtividade']);
        expect(positions(dest)).toEqual([0, 1]);
    });

    it('inter: m+1 insere no fim do destino', async () => {
        const sheet = multiSheet();
        sheet.attributes.sections.push({
            name: 'Perícias',
            position: 1,
            type: 0,
            attributes: [{ name: 'Furtividade', value: '3', position: 0, type: Attribute_Type.TEXT }]
        });

        const result = await SheetServices.validateMoveAttribute(sheet, 'Atributos', 'Destreza', '2', 'Perícias');

        expect(Array.isArray(result)).toBe(false);
        expect(names(sectionByName(result, 'Perícias'))).toEqual(['Furtividade', 'Destreza']);
    });

    it('inter: cria a seção de destino no fim quando ela não existe', async () => {
        const result = await SheetServices.validateMoveAttribute(multiSheet(), 'Atributos', 'Força', '1', 'Nova Seção');

        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections).toHaveLength(2);

        const created = result.attributes.sections[1];
        expect(created).toEqual(
            expect.objectContaining({ name: 'Nova Seção', position: 1, type: 0 })
        );
        expect(names(created)).toEqual(['Força']);
        expect(positions(created)).toEqual([0]);
        expect(names(sectionByName(result, 'Atributos'))).toEqual(['Destreza', 'Constituição']);
    });

    it('inter: posição acima de m+1 retorna position-invalid', async () => {
        const sheet = multiSheet();
        sheet.attributes.sections.push({ name: 'Vazia', position: 1, type: 0, attributes: [] });

        const result = await SheetServices.validateMoveAttribute(sheet, 'Atributos', 'Força', '2', 'Vazia');

        expect(result).toEqual([{ field: 'position', code: 'position-invalid' }]);
    });

    it('inter: destino inexistente só aceita a posição 1', async () => {
        const result = await SheetServices.validateMoveAttribute(
            multiSheet(),
            'Atributos',
            'Força',
            '2',
            'Nova Seção'
        );

        expect(result).toEqual([{ field: 'position', code: 'position-invalid' }]);
    });

    it('inter: nome duplicado no destino retorna name-duplicate', async () => {
        const sheet = multiSheet();
        sheet.attributes.sections.push({
            name: 'Cópia',
            position: 1,
            type: 0,
            attributes: [{ name: 'Força', value: '99', position: 0, type: Attribute_Type.TEXT }]
        });

        const result = await SheetServices.validateMoveAttribute(sheet, 'Atributos', 'Força', '1', 'Cópia');

        expect(result).toEqual([{ field: 'attribute', code: 'name-duplicate' }]);
    });

    it('inter: preserva tipo e valor do atributo', async () => {
        const result = await SheetServices.validateMoveAttribute(multiSheet(), 'Atributos', 'Destreza', '1', 'Nova');

        const moved = sectionByName(result, 'Nova').attributes[0];
        expect(moved).toEqual(
            expect.objectContaining({ name: 'Destreza', type: Attribute_Type.NUMBER, value: '8' })
        );
    });

    it('seção de origem inexistente retorna section-not-found', async () => {
        const result = await SheetServices.validateMoveAttribute(multiSheet(), 'Nada', 'Força', '1');

        expect(result).toEqual([{ field: 'section', code: 'section-not-found' }]);
    });

    it('atributo inexistente retorna attribute-not-found', async () => {
        const result = await SheetServices.validateMoveAttribute(multiSheet(), 'Atributos', 'Nada', '1');

        expect(result).toEqual([{ field: 'attribute', code: 'attribute-not-found' }]);
    });

    it('converte ficha legacy antes de mover', async () => {
        const sheet = baseSheet();
        sheet.legacy = true;
        sheet.attributes = { Força: '10', Destreza: '8' };

        const result = await SheetServices.validateMoveAttribute(sheet, 'Info 1', 'Força', '2');

        expect(Array.isArray(result)).toBe(false);
        expect(names(result.attributes.sections[0])).toEqual(['Destreza', 'Força']);
    });

    it('nome de seção de destino inválido retorna section-invalid', async () => {
        const result = await SheetServices.validateMoveAttribute(
            multiSheet(),
            'Atributos',
            'Força',
            '1',
            'select * from users'
        );

        expect(result).toEqual(expect.arrayContaining([{ field: 'section', code: 'section-invalid' }]));
    });
});

describe('validateRenameSection / validateRenameAttribute', () => {
    it('renomeia secao', async () => {
        const result = await SheetServices.validateRenameSection(baseSheet(), 'Atributos', 'Perícias');
        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections[0].name).toBe('Perícias');
    });

    it('renomear para nome duplicado retorna name-duplicate', async () => {
        const sheet = baseSheet();
        sheet.attributes.sections.push({ name: 'Perícias', position: 1, type: 0, attributes: [] });

        const result = await SheetServices.validateRenameSection(sheet, 'Atributos', 'Perícias');
        expect(result).toEqual([{ field: 'section', code: 'name-duplicate' }]);
    });

    it('renomeia atributo', async () => {
        const result = await SheetServices.validateRenameAttribute(
            baseSheet(),
            'Atributos',
            'Força',
            'Destreza'
        );
        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections[0].attributes[0].name).toBe('Destreza');
    });

    it('secao inexistente retorna section-not-found', async () => {
        const result = await SheetServices.validateRenameAttribute(
            baseSheet(),
            'Inexistente',
            'Força',
            'Destreza'
        );
        expect(result).toEqual([{ field: 'section', code: 'section-not-found' }]);
    });

    it('atributo inexistente retorna attribute-not-found', async () => {
        const result = await SheetServices.validateRenameAttribute(
            baseSheet(),
            'Atributos',
            'Inexistente',
            'Destreza'
        );
        expect(result).toEqual([{ field: 'attribute', code: 'attribute-not-found' }]);
    });

    it('novo nome duplicado retorna name-duplicate', async () => {
        const sheet = baseSheet();
        sheet.attributes.sections[0].attributes.push({
            name: 'Destreza',
            value: '8',
            position: 1,
            type: Attribute_Type.TEXT
        });

        const result = await SheetServices.validateRenameAttribute(sheet, 'Atributos', 'Força', 'Destreza');
        expect(result).toEqual([{ field: 'attribute', code: 'name-duplicate' }]);
    });

    it('novo nome vazio retorna name-size', async () => {
        const result = await SheetServices.validateRenameAttribute(baseSheet(), 'Atributos', 'Força', '');
        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'name-size' }]));
    });

    it('novo nome invalido (SQL) retorna name-invalid', async () => {
        const result = await SheetServices.validateRenameAttribute(
            baseSheet(),
            'Atributos',
            'Força',
            'select * from users'
        );
        expect(result).toEqual(expect.arrayContaining([{ field: 'attribute', code: 'name-invalid' }]));
    });

    it('secao invalida (SQL) retorna section-invalid', async () => {
        const result = await SheetServices.validateRenameAttribute(
            baseSheet(),
            'select * from users',
            'Força',
            'Destreza'
        );
        expect(result).toEqual(expect.arrayContaining([{ field: 'section', code: 'section-invalid' }]));
    });

    it('secao inexistente ao renomear secao retorna section-not-found', async () => {
        const result = await SheetServices.validateRenameSection(baseSheet(), 'Inexistente', 'Nova');
        expect(result).toEqual([{ field: 'section', code: 'section-not-found' }]);
    });

    it('novo nome de secao vazio retorna section-size', async () => {
        const result = await SheetServices.validateRenameSection(baseSheet(), 'Atributos', '');
        expect(result).toEqual(expect.arrayContaining([{ field: 'section', code: 'section-size' }]));
    });

    it('novo nome de secao invalido (SQL) retorna section-invalid', async () => {
        const result = await SheetServices.validateRenameSection(
            baseSheet(),
            'Atributos',
            'select * from users'
        );
        expect(result).toEqual(expect.arrayContaining([{ field: 'section', code: 'section-invalid' }]));
    });

    it('converte ficha legacy antes de renomear secao', async () => {
        const sheet = baseSheet();
        sheet.legacy = true;
        sheet.attributes = { Força: '10' };

        const result = await SheetServices.validateRenameSection(sheet, 'Info 1', 'Nova');
        expect(Array.isArray(result)).toBe(false);
        expect(result.attributes.sections[0].name).toBe('Nova');
    });
});

describe('hash/verify password', () => {
    it('roundtrip bcrypt', async () => {
        const hash = await SheetServices.hashPasswordValue('minha-senha');
        expect(hash).toMatch(/^\$2[aby]\$/);
        await expect(
            SheetServices.verifySheetPassword({ sheet_password: hash }, 'minha-senha')
        ).resolves.toBe(true);
        await expect(
            SheetServices.verifySheetPassword({ sheet_password: hash }, 'errada')
        ).resolves.toBe(false);
    });

    it('fallback plaintext para senhas legadas', async () => {
        await expect(
            SheetServices.verifySheetPassword({ sheet_password: 'abc' }, 'abc')
        ).resolves.toBe(true);
    });

    it('fallback plaintext rejeita senha diferente sem throw (timingSafeEqual)', async () => {
        await expect(
            SheetServices.verifySheetPassword({ sheet_password: 'abc' }, 'abd')
        ).resolves.toBe(false);
        await expect(
            SheetServices.verifySheetPassword({ sheet_password: 'abc' }, 'abc-muito-maior')
        ).resolves.toBe(false);
    });

    it('ficha nula retorna false sem throw', async () => {
        await expect(SheetServices.verifySheetPassword(null, 'abc')).resolves.toBe(false);
    });
});

describe('convertLegacySheet', () => {
    it('converte mapa legado em secoes', () => {
        const sheet = baseSheet();
        sheet.legacy = true;
        sheet.attributes = { Força: '10', Nome: 'Bob' };

        const converted = SheetServices.convertLegacySheet(sheet);
        expect(converted.legacy).toBe(false);
        expect(converted.attributes.sections[0].name).toBe('Info 1');
        expect(converted.attributes.sections[0].attributes).toHaveLength(2);
    });

    it('mantem ficha moderna intacta', () => {
        const sheet = baseSheet();
        expect(SheetServices.convertLegacySheet(sheet)).toBe(sheet);
    });

    it('attributes nulo reseta para secoes vazias', () => {
        const sheet = baseSheet();
        sheet.legacy = true;
        sheet.attributes = null;

        const converted = SheetServices.convertLegacySheet(sheet);
        expect(converted.legacy).toBe(false);
        expect(converted.attributes).toEqual({ sections: [] });
    });

    it('ficha legacy ja com secoes so desmarca legacy', () => {
        const sheet = baseSheet();
        sheet.legacy = true;

        const converted = SheetServices.convertLegacySheet(sheet);
        expect(converted.legacy).toBe(false);
        expect(converted.attributes.sections).toHaveLength(1);
    });

    it('mais de 25 atributos geram varias secoes Info', () => {
        const sheet = baseSheet();
        sheet.legacy = true;
        const raw = {};
        for (let i = 0; i < 30; i++) {
            raw[`attr${i}`] = `${i}`;
        }
        sheet.attributes = raw;

        const converted = SheetServices.convertLegacySheet(sheet);
        const sections = converted.attributes.sections;
        expect(sections).toHaveLength(2);
        expect(sections[0].name).toBe('Info 1');
        expect(sections[1].name).toBe('Info 2');
    });
});
