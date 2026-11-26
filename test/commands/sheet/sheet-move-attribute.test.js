// Testes do /ficha_mover_atributo (reuso dos mocks de rest/database).
jest.mock('../../../src/configs/rest', () => require('../../mocks/rest'));
jest.mock('../../../src/configs/database', () => require('../../mocks/database'));

const appModule = require('../../../src/app');
const app = appModule.default;
const { ready } = appModule;
const rest = require('../../../src/configs/rest').default;
const db = require('../../../src/configs/database').default;
const sheetNameCache = require('../../../src/resources/cache/sheet-name.cache').default;
const {
    fakeSheetRow,
    lastWebhookBody,
    setupDefaultDbMocks,
    setupDefaultRestMocks
} = require('../../helpers/mock-factories');
const {
    buildAutocompleteInteraction,
    buildCommandInteraction,
    postCommandAndWaitReply,
    postSignedInteraction,
    waitAppReady
} = require('../../helpers/interaction-factory');

const mockRest = rest;
const mockDb = db;

const multiSectionSheet = (overrides = {}) =>
    fakeSheetRow({
        id: 10,
        user_id: 1,
        sheet_name: 'Test Sheet',
        attributes: {
            sections: [
                {
                    name: 'Atributos',
                    position: 0,
                    type: 0,
                    attributes: [
                        { name: 'Força', value: '10', position: 0, type: 0 },
                        { name: 'Destreza', value: '8', position: 1, type: 1 },
                        { name: 'Constituição', value: '6', position: 2, type: 0 }
                    ]
                },
                {
                    name: 'Perícias',
                    position: 1,
                    type: 0,
                    attributes: [{ name: 'Furtividade', value: '3', position: 0, type: 0 }]
                }
            ]
        },
        ...overrides
    });

const moveOpts = (attribute, newPosition, newSection, sheetName = 'Test Sheet') => {
    const options = [
        { name: 'sheet_name', type: 3, value: sheetName },
        { name: 'section', type: 3, value: 'Atributos' },
        { name: 'attribute', type: 3, value: attribute },
        { name: 'new_position', type: 3, value: newPosition }
    ];

    if (newSection !== undefined) {
        options.push({ name: 'new_section', type: 3, value: newSection });
    }

    return options;
};

const lastUpdatedSheet = () => {
    const calls = mockDb.sheets.update.mock.calls;
    return calls[calls.length - 1][0].data;
};

const sectionByName = (sheetData, name) => sheetData.attributes.sections.find(s => s.name === name);

beforeAll(async () => {
    await waitAppReady();
    await ready;
});

beforeEach(() => {
    setupDefaultRestMocks(mockRest);
    setupDefaultDbMocks(mockDb);
});

describe('/ficha_mover_atributo intra-seção', () => {
    it('move para a posição 1 e reindexa a seção', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet_move_attribute', options: moveOpts('Constituição', '1') })
        );

        expect(mockDb.sheets.update).toHaveBeenCalled();
        const section = sectionByName(lastUpdatedSheet(), 'Atributos');
        expect(section.attributes.map(a => a.name)).toEqual(['Constituição', 'Força', 'Destreza']);
        expect(section.attributes.map(a => a.position)).toEqual([0, 1, 2]);
        expect(lastWebhookBody(mockRest).content).toContain('movido para a seção "Atributos"');
        expect(lastWebhookBody(mockRest).content).toContain('na posição 1');
    });

    it('move para o fim usando a posição n (1-based)', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet_move_attribute', options: moveOpts('Força', '3') })
        );

        const section = sectionByName(lastUpdatedSheet(), 'Atributos');
        expect(section.attributes.map(a => a.name)).toEqual(['Destreza', 'Constituição', 'Força']);
        expect(section.attributes.map(a => a.position)).toEqual([0, 1, 2]);
    });

    it('mover para a própria posição é sucesso sem mudança', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet_move_attribute', options: moveOpts('Destreza', '2') })
        );

        const section = sectionByName(lastUpdatedSheet(), 'Atributos');
        expect(section.attributes.map(a => a.name)).toEqual(['Força', 'Destreza', 'Constituição']);
        expect(lastWebhookBody(mockRest).content).toContain('movido para a seção "Atributos"');
    });

    it('mensagem de sucesso usa o índice real (1-based), não o position gravado', async () => {
        const sheet = multiSectionSheet();

        // Dados com position divergente do array: mover para a própria posição
        // não reindexa nada, então só o índice computado pode estar certo.
        sheet.attributes.sections[0].attributes.forEach((attribute, index) => {
            attribute.position = 9 + index;
        });
        mockDb.sheets.findFirst.mockResolvedValue(sheet);

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet_move_attribute', options: moveOpts('Destreza', '2') })
        );

        expect(lastWebhookBody(mockRest).content).toContain('na posição 2');
        expect(lastWebhookBody(mockRest).content).not.toContain('na posição 11');
    });

    it('position 0 retorna position-invalid', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet_move_attribute', options: moveOpts('Força', '0') })
        );

        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('A posição deve ser um número inteiro de 1 até o total de itens');
    });

    it('position negativa retorna position-invalid', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet_move_attribute', options: moveOpts('Força', '-1') })
        );

        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('A posição deve ser um número inteiro de 1 até o total de itens');
    });

    it('position não inteira retorna position-invalid', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet_move_attribute', options: moveOpts('Força', '1.5') })
        );

        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('A posição deve ser um número inteiro de 1 até o total de itens');
    });

    it('position n+1 retorna position-invalid no intra', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet_move_attribute', options: moveOpts('Força', '4') })
        );

        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('A posição deve ser um número inteiro de 1 até o total de itens');
    });

    it('normaliza espaços em volta do nome da seção (trim)', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_move_attribute',
                options: [
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' },
                    { name: 'section', type: 3, value: ' Atributos ' },
                    { name: 'attribute', type: 3, value: 'Força' },
                    { name: 'new_position', type: 3, value: '1' }
                ]
            })
        );

        expect(mockDb.sheets.update).toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('movido para a seção "Atributos"');
    });
});

describe('/ficha_mover_atributo inter-seção', () => {
    it('move para uma seção existente na posição 1 e reindexa as duas', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_move_attribute',
                options: moveOpts('Destreza', '1', 'Perícias')
            })
        );

        const updated = lastUpdatedSheet();
        const origin = sectionByName(updated, 'Atributos');
        const dest = sectionByName(updated, 'Perícias');

        expect(origin.attributes.map(a => a.name)).toEqual(['Força', 'Constituição']);
        expect(origin.attributes.map(a => a.position)).toEqual([0, 1]);
        expect(dest.attributes.map(a => a.name)).toEqual(['Destreza', 'Furtividade']);
        expect(dest.attributes.map(a => a.position)).toEqual([0, 1]);
        expect(lastWebhookBody(mockRest).content).toContain('na posição 1');
    });

    it('grava o update na ficha certa (where.id = sheet.id)', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet_move_attribute', options: moveOpts('Destreza', '1', 'Perícias') })
        );

        expect(mockDb.sheets.update).toHaveBeenCalledTimes(1);

        const payload = mockDb.sheets.update.mock.calls[0][0];
        expect(payload.where).toEqual({ id: 10 });
    });

    it('move para o fim do destino usando m+1', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_move_attribute',
                options: moveOpts('Destreza', '2', 'Perícias')
            })
        );

        const dest = sectionByName(lastUpdatedSheet(), 'Perícias');
        expect(dest.attributes.map(a => a.name)).toEqual(['Furtividade', 'Destreza']);
    });

    it('cria a seção de destino quando ela não existe', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_move_attribute',
                options: moveOpts('Força', '1', 'Nova Seção')
            })
        );

        const updated = lastUpdatedSheet();
        expect(updated.attributes.sections).toHaveLength(3);

        const created = sectionByName(updated, 'Nova Seção');
        expect(created).toEqual(expect.objectContaining({ type: 0 }));
        expect(created.attributes.map(a => a.name)).toEqual(['Força']);
        expect(created.attributes.map(a => a.position)).toEqual([0]);
    });

    it('destino novo só aceita a posição 1', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_move_attribute',
                options: moveOpts('Força', '2', 'Nova Seção')
            })
        );

        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('A posição deve ser um número inteiro de 1 até o total de itens');
    });

    it('preserva o tipo do atributo movido', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_move_attribute',
                options: moveOpts('Destreza', '1', 'Perícias')
            })
        );

        const moved = sectionByName(lastUpdatedSheet(), 'Perícias').attributes.find(
            a => a.name === 'Destreza'
        );
        expect(moved).toEqual(expect.objectContaining({ type: 1, value: '8' }));
    });

    it('nome duplicado no destino retorna attribute-name-duplicate', async () => {
        const sheet = multiSectionSheet();
        sheet.attributes.sections[1].attributes.push({
            name: 'Força',
            value: '99',
            position: 1,
            type: 0
        });
        mockDb.sheets.findFirst.mockResolvedValue(sheet);

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_move_attribute',
                options: moveOpts('Força', '1', 'Perícias')
            })
        );

        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('Já existe um atributo com esse nome nesta seção');
    });
});

describe('/ficha_mover_atributo bloqueios e permissoes', () => {
    it('bloqueia seção especial de origem com link do site', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({
                user_id: 1,
                attributes: {
                    sections: [
                        {
                            name: 'Descrição',
                            position: 0,
                            type: 1,
                            attributes: [{ name: 'Texto', value: 'x', position: 0, type: 0 }]
                        }
                    ]
                }
            })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_move_attribute',
                options: [
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' },
                    { name: 'section', type: 3, value: 'Descrição' },
                    { name: 'attribute', type: 3, value: 'Texto' },
                    { name: 'new_position', type: 3, value: '0' }
                ]
            })
        );

        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        const content = lastWebhookBody(mockRest).content;
        expect(content).toContain('só pode ser editada no site');
        expect(content).toContain('?id=10');
    });

    it('bloqueia atributo especial (status) com link do site', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({
                user_id: 1,
                attributes: {
                    sections: [
                        {
                            name: 'Atributos',
                            position: 0,
                            type: 0,
                            attributes: [
                                { name: 'Estado', value: { items: [] }, position: 0, type: 5 },
                                { name: 'Força', value: '10', position: 1, type: 0 }
                            ]
                        }
                    ]
                }
            })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_move_attribute',
                options: [
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' },
                    { name: 'section', type: 3, value: 'Atributos' },
                    { name: 'attribute', type: 3, value: 'Estado' },
                    { name: 'new_position', type: 3, value: '1' }
                ]
            })
        );

        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('Este atributo só pode ser editado no site do Kami');
    });

    it('bloqueia destino em seção especial', async () => {
        const sheet = multiSectionSheet();
        sheet.attributes.sections[1].type = 1;
        mockDb.sheets.findFirst.mockResolvedValue(sheet);

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_move_attribute',
                options: moveOpts('Força', '0', 'Perícias')
            })
        );

        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('só pode ser editada no site');
    });

    it('ficha de outro usuario responde not-sheet-owner', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet({ user_id: 2 }));

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet_move_attribute', options: moveOpts('Força', '0') })
        );

        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('Você não é o dono dessa ficha');
    });

    it('ficha inexistente responde sheet-not-found', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(null);

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet_move_attribute', options: moveOpts('Força', '0') })
        );

        const content = lastWebhookBody(mockRest).content;
        expect(content).toContain('não encontrada');
        expect(content).toContain('"Test Sheet"');
        expect(content).not.toContain('$sheet$');
    });

    it('atributo inexistente retorna attribute-not-found', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet_move_attribute', options: moveOpts('Nada', '0') })
        );

        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('Atributo não encontrado');
    });

    it('ficha legacy é migrada antes de mover', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({ id: 10, user_id: 1, legacy: true, attributes: { Força: '10', Destreza: '8' } })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_move_attribute',
                options: [
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' },
                    { name: 'section', type: 3, value: 'Info 1' },
                    { name: 'attribute', type: 3, value: 'Força' },
                    { name: 'new_position', type: 3, value: '1' }
                ]
            })
        );

        expect(lastWebhookBody(mockRest).content).toContain('movido');
        expect(mockDb.sheets.update).toHaveBeenCalled();
    });

    it('aceita nomes de opção em pt-br', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_move_attribute',
                options: [
                    { name: 'nome_da_ficha', type: 3, value: 'Test Sheet' },
                    { name: 'secao', type: 3, value: 'Atributos' },
                    { name: 'atributo', type: 3, value: 'Força' },
                    { name: 'nova_posicao', type: 3, value: '1' },
                    { name: 'nova_secao', type: 3, value: 'Perícias' }
                ]
            })
        );

        expect(sectionByName(lastUpdatedSheet(), 'Perícias').attributes).toEqual(
            expect.arrayContaining([expect.objectContaining({ name: 'Força' })])
        );
    });
});

describe('/ficha_mover_atributo layout', () => {
    it('intra preserva a entrada do atributo e o resto do layout', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            multiSectionSheet({
                sheet_layout: {
                    sections: {
                        Atributos: {
                            attributes: {
                                Força: { span: 1, rows: 1 },
                                Destreza: { span: 2, rows: 1 }
                            },
                            full: ['Força', 'Destreza'],
                            header: { title: 'Força' }
                        }
                    }
                }
            })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet_move_attribute', options: moveOpts('Força', '3') })
        );

        const updated = lastUpdatedSheet();
        expect(sectionByName(updated, 'Atributos').attributes.map(a => a.name)).toEqual([
            'Destreza',
            'Constituição',
            'Força'
        ]);

        const layout = updated.sheet_layout;
        expect(layout.sections.Atributos.attributes.Força).toEqual({ span: 1, rows: 1 });
        expect(layout.sections.Atributos.attributes.Destreza).toEqual({ span: 2, rows: 1 });
        expect(layout.sections.Atributos.full).toEqual(['Força', 'Destreza']);
        expect(layout.sections.Atributos.header.title).toBe('Força');
    });

    it('remove a entrada antiga do atributo e mantém o resto do layout', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            multiSectionSheet({
                sheet_layout: {
                    sections: {
                        Atributos: {
                            attributes: {
                                Força: { span: 1, rows: 1 },
                                Destreza: { span: 2, rows: 1 }
                            },
                            full: ['Força', 'Destreza'],
                            header: { title: 'Força' }
                        },
                        Perícias: {
                            attributes: {
                                Furtividade: { span: 1, rows: 1 }
                            },
                            full: ['Furtividade']
                        }
                    }
                }
            })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_move_attribute',
                options: moveOpts('Força', '1', 'Perícias')
            })
        );

        const layout = lastUpdatedSheet().sheet_layout;
        expect(layout.sections.Atributos.attributes).not.toHaveProperty('Força');
        expect(layout.sections.Atributos.attributes.Destreza).toEqual({ span: 2, rows: 1 });
        expect(layout.sections.Atributos.full).toEqual(['Destreza']);
        expect(layout.sections.Atributos.header.title).toBeUndefined();
        expect(layout.sections.Perícias.attributes.Furtividade).toEqual({ span: 1, rows: 1 });
        expect(layout.sections.Perícias.full).toEqual(['Furtividade']);
    });
});

describe('/ficha_mover_atributo autocomplete', () => {
    const ctx = [
        { name: 'sheet_name', type: 3, value: 'Test Sheet' },
        { name: 'section', type: 3, value: 'Atributos' }
    ];

    it('sheet_name sugere nomes do cache', async () => {
        sheetNameCache.add(1, 'Test Sheet');

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet_move_attribute',
                focusedOption: { name: 'sheet_name', type: 3, value: 'Test' }
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(8);
        expect(res.body.data.choices.length).toBeGreaterThan(0);
    });

    it('section sugere seções da ficha', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet_move_attribute',
                focusedOption: { name: 'section', type: 3, value: 'Per' },
                options: [{ name: 'sheet_name', type: 3, value: 'Test Sheet' }]
            })
        );

        expect(JSON.stringify(res.body.data.choices)).toContain('Perícias');
    });

    it('section marca seção especial como somente site sem mudar o value', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            multiSectionSheet({
                attributes: {
                    sections: [
                        {
                            name: 'Descrição',
                            position: 0,
                            type: 1,
                            attributes: []
                        }
                    ]
                }
            })
        );

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet_move_attribute',
                focusedOption: { name: 'section', type: 3, value: 'Des' },
                options: [{ name: 'sheet_name', type: 3, value: 'Test Sheet' }]
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(8);
        expect(res.body.data.choices).toEqual(
            expect.arrayContaining([{ name: 'Descrição | Somente site', value: 'Descrição' }])
        );
    });

    it('attribute mostra o tipo e marca especiais como somente site', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            multiSectionSheet({
                attributes: {
                    sections: [
                        {
                            name: 'Atributos',
                            position: 0,
                            type: 0,
                            attributes: [
                                { name: 'Força', value: '10', position: 0, type: 0 },
                                { name: 'Tabela', value: {}, position: 1, type: 6 }
                            ]
                        }
                    ]
                }
            })
        );

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet_move_attribute',
                focusedOption: { name: 'attribute', type: 3, value: '' },
                options: ctx
            })
        );

        const choices = JSON.stringify(res.body.data.choices);
        expect(choices).toContain('Força | Texto');
        expect(choices).toContain('Tabela | Tabela | Somente site');
    });

    it('new_position intra sugere Antes/Atual/Depois e omite Fim duplicado', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet_move_attribute',
                focusedOption: { name: 'new_position', type: 3, value: '' },
                options: [...ctx, { name: 'attribute', type: 3, value: 'Destreza' }]
            })
        );

        const choices = res.body.data.choices;
        expect(JSON.stringify(choices)).toContain('Antes: Força | 1');
        expect(JSON.stringify(choices)).toContain('Atual: Destreza | 2');
        expect(JSON.stringify(choices)).toContain('Depois: Constituição | 3');
        // Fim (3) coincide com "Depois": escolher o outro dá o mesmo valor.
        expect(JSON.stringify(choices)).not.toContain('Fim:');

        const values = choices.map(choice => choice.value);
        expect(new Set(values).size).toBe(values.length);
    });

    it('new_position intra ignora position gravado nos rótulos', async () => {
        const sheet = multiSectionSheet();
        sheet.attributes.sections[0].attributes.forEach((a, index) => {
            a.position = 9 + index;
        });
        mockDb.sheets.findFirst.mockResolvedValue(sheet);

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet_move_attribute',
                focusedOption: { name: 'new_position', type: 3, value: '' },
                options: [...ctx, { name: 'attribute', type: 3, value: 'Destreza' }]
            })
        );

        const choices = JSON.stringify(res.body.data.choices);
        expect(choices).toContain('Atual: Destreza | 2');
        expect(choices).toContain('Antes: Força | 1');
        expect(choices).not.toContain('| 10');
    });

    it('new_position inter sugere posições intermediárias do destino', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            multiSectionSheet({
                attributes: {
                    sections: [
                        {
                            name: 'Atributos',
                            position: 0,
                            type: 0,
                            attributes: [
                                { name: 'Força', value: '10', position: 0, type: 0 },
                                { name: 'Destreza', value: '8', position: 1, type: 1 }
                            ]
                        },
                        {
                            name: 'Perícias',
                            position: 1,
                            type: 0,
                            attributes: [
                                { name: 'Furtividade', value: '3', position: 0, type: 0 },
                                { name: 'Atletismo', value: '4', position: 1, type: 0 },
                                { name: 'Investigação', value: '5', position: 2, type: 0 }
                            ]
                        }
                    ]
                }
            })
        );

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet_move_attribute',
                focusedOption: { name: 'new_position', type: 3, value: '' },
                options: [
                    ...ctx,
                    { name: 'attribute', type: 3, value: 'Força' },
                    { name: 'new_section', type: 3, value: 'Perícias' }
                ]
            })
        );

        const choices = res.body.data.choices;
        const labels = choices.map(choice => choice.name);

        expect(labels).toContain('Início: 1');
        // "Antes de Furtividade | 1" é omitido: Início já cobre o valor 1.
        expect(labels).not.toContain('Antes de Furtividade | 1');
        expect(labels).toContain('Antes de Atletismo | 2');
        expect(labels).toContain('Antes de Investigação | 3');
        expect(labels).toContain('Fim: 4');

        const values = choices.map(choice => choice.value);
        expect(new Set(values).size).toBe(values.length);
    });

    it('new_position com nova_seção usa o destino', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet_move_attribute',
                focusedOption: { name: 'new_position', type: 3, value: '' },
                options: [
                    ...ctx,
                    { name: 'attribute', type: 3, value: 'Força' },
                    { name: 'new_section', type: 3, value: 'Perícias' }
                ]
            })
        );

        const choices = JSON.stringify(res.body.data.choices);
        expect(choices).toContain('Início: 1');
        expect(choices).toContain('Fim: 2');
        expect(choices).not.toContain('Atual: Força');
    });

    it('new_position com destino inexistente sugere Fim: 1', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet_move_attribute',
                focusedOption: { name: 'new_position', type: 3, value: '' },
                options: [
                    ...ctx,
                    { name: 'attribute', type: 3, value: 'Força' },
                    { name: 'new_section', type: 3, value: 'Nova Seção' }
                ]
            })
        );

        expect(res.body.data.choices).toEqual([{ name: 'Fim: 1', value: '1' }]);
    });

    it('new_position trunca rótulos acima de 100 caracteres sem mudar o value', async () => {
        // "Antes de " (9) + 97 + " | 2" (4) = 110 > 100 (limite do Discord).
        const longName = 'A'.repeat(97);
        mockDb.sheets.findFirst.mockResolvedValue(
            multiSectionSheet({
                attributes: {
                    sections: [
                        {
                            name: 'Atributos',
                            position: 0,
                            type: 0,
                            attributes: [{ name: 'Força', value: '10', position: 0, type: 0 }]
                        },
                        {
                            name: 'Perícias',
                            position: 1,
                            type: 0,
                            attributes: [
                                { name: 'Furtividade', value: '3', position: 0, type: 0 },
                                { name: longName, value: '4', position: 1, type: 0 }
                            ]
                        }
                    ]
                }
            })
        );

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet_move_attribute',
                focusedOption: { name: 'new_position', type: 3, value: '' },
                options: [
                    ...ctx,
                    { name: 'attribute', type: 3, value: 'Força' },
                    { name: 'new_section', type: 3, value: 'Perícias' }
                ]
            })
        );

        const choices = res.body.data.choices;

        for (const choice of choices) {
            expect(choice.name.length).toBeLessThanOrEqual(100);
        }

        // O rótulo longo foi cortado com …, mas o value continua sendo a posição.
        const before = choices.find(choice => choice.value === '2');
        expect(before).toBeDefined();
        expect(before.name.startsWith('Antes de AAAA')).toBe(true);
        expect(before.name.endsWith('…')).toBe(true);
    });

    it('new_section sugere todas as seções', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(multiSectionSheet());

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet_move_attribute',
                focusedOption: { name: 'new_section', type: 3, value: '' },
                options: ctx
            })
        );

        const choices = JSON.stringify(res.body.data.choices);
        expect(choices).toContain('Atributos');
        expect(choices).toContain('Perícias');
    });

    it('sem sheet_name responde vazio', async () => {
        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet_move_attribute',
                focusedOption: { name: 'section', type: 3, value: 'At' }
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.data.choices).toEqual([]);
    });

    it('ficha legacy migra e sugere', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({ id: 10, user_id: 1, legacy: true, attributes: { Força: '10' } })
        );

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet_move_attribute',
                focusedOption: { name: 'section', type: 3, value: 'In' },
                options: [{ name: 'sheet_name', type: 3, value: 'Test Sheet' }]
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.data.choices.length).toBeGreaterThan(0);
    });

    it('erro do banco responde vazio sem derrubar a requisição', async () => {
        mockDb.sheets.findFirst.mockRejectedValue(new Error('db fora do ar'));

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet_move_attribute',
                focusedOption: { name: 'section', type: 3, value: 'In' },
                options: [{ name: 'sheet_name', type: 3, value: 'Test Sheet' }]
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.data.choices).toEqual([]);
    });
});
