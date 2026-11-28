import { ButtonBuilder, ActionRowBuilder } from '@discordjs/builders';
import { Interaction } from '../../resources/utils/interaction-handler';
import { localization } from '../../resources/localization';
import { sheetErrorKey } from '../../resources/localization/sheet-errors';
import { ButtonStyle } from 'discord-api-types/v10';
import { Attribute_Type, Command_Category } from '../../types/enums';
import sheetNameCache from '../../resources/cache/sheet-name.cache';
import { similaritySearch } from '../../resources/utils/string-similarity';
import SheetController from '../../controllers/sheet.controller';
import SheetServices from '../../services/sheet.services';
import rest from '../../configs/rest';
import { Routes } from 'discord-api-types/rest/v10';
import commands from '../../commands';
import { randomUUID } from 'crypto';
import actionHandler from '../../resources/utils/action-handler';
import logger from '../../configs/logger';
import { Sheet_Name } from '../../types/validations';
import syncSheet from '../../resources/utils/sync-sheet';
import migrateLegacySheet from '../../resources/utils/migrate-legacy-sheet';
import { buildSheetSiteUrl } from '../../resources/utils/sheet-site';
import { getEditBlock } from '../../resources/utils/sheet-editability';
import { formatAttributeChoice, formatSectionChoice } from '../../resources/utils/sheet-labels';

/** Mesmo trim + vírgula→ponto que o service aplica antes de validar números. */
function normalizeDecimal(value: string): string {
    return value.trim().replace(',', '.');
}

/** Erro amigável de nome de ficha inválido, usado antes de publicar botões. */
function getSheetNameError(language: Available_Languages, err: any): string {
    if (err?.code === 'Exceeded the maximum of 32 characters') {
        return localization(language, 'sheet|error-sheet-name-too-long');
    }

    if (err?.code === 'Contains invalid characters') {
        return localization(language, 'sheet|error-sheet-name-invalid');
    }

    logger.logText('ERROR', `Unknown sheet name validation error: ${err}`);

    return localization(language, 'sheet|error-sheet-name-invalid');
}

/** Neutraliza menção e limita o nome exibido na confirmação pública. */
function formatSheetNameForDisplay(name: string, maxLength = 100): string {
    const escaped = `${name}`.replace(/@/g, '@\u200b');

    return escaped.length > maxLength ? `${escaped.slice(0, Math.max(0, maxLength - 1))}…` : escaped;
}

/**
 * Quantidade de item de lista: a lista é uma contagem, então só inteiro
 * positivo é uma sugestão válida ("2.5" e "0" nunca são ecoados).
 */
function parseListQuantity(value: string): number | null {
    const normalized = normalizeDecimal(value);

    if (!/^\d+$/.test(normalized)) {
        return null;
    }

    const quantity = Number(normalized);

    return Number.isInteger(quantity) && quantity > 0 ? quantity : null;
}

export default {
    ownerOnly: false,
    commandNames: {
        'pt-br': 'ficha',
        'en-us': 'sheet'
    },
    fullNames: {
        'pt-br': 'Ficha',
        'en-us': 'Sheet'
    },
    descriptions: {
        'pt-br': 'Cria/edita uma ficha.',
        'en-us': 'Create/edit a sheet.'
    },
    arguments: {
        'pt-br': [
            {
                name: 'nome_da_ficha',
                description: 'Nome da ficha que deseja criar/editar.',
                type: 'STRING',
                required: true,
                autocomplete: true
            },
            {
                name: 'secao',
                description: 'Nome da seção que deseja adicionar/editar na sua ficha.',
                type: 'STRING',
                required: true,
                autocomplete: true
            },
            {
                name: 'atributo',
                description: 'Atributo que deseja adicionar/editar na sua ficha.',
                type: 'STRING',
                required: true,
                autocomplete: true
            },
            {
                name: 'valor',
                description: 'Valor que o atributo terá. O formato do valor depende do tipo de componente.',
                type: 'STRING',
                required: true,
                autocomplete: true
            }
        ],
        'en-us': [
            {
                name: 'sheet_name',
                description: 'Sheet name you want to create/edit.',
                type: 'STRING',
                required: true,
                autocomplete: true
            },
            {
                name: 'section',
                description: 'Name of the section you want to add/edit in your sheet.',
                type: 'STRING',
                required: true,
                autocomplete: true
            },
            {
                name: 'attribute',
                description: 'Attribute you want to add/edit in your sheet.',
                type: 'STRING',
                required: true,
                autocomplete: true
            },
            {
                name: 'value',
                description: 'Value that the attribute will have. The value format depends on the component type.',
                type: 'STRING',
                required: true,
                autocomplete: true
            }
        ]
    },
    type: 1,
    category: Command_Category.SHEET_ALTER,
    run: async (int: Interaction, language: Available_Languages) => {
        const sheetName = int.getArgs().get('sheet_name').value;
        const section = int.getArgs().get('section').value;
        const attribute = int.getArgs().get('attribute').value;
        const value = int.getArgs().get('value').value;

        let sheet = await SheetController.getByUserIdAndSheetName(int.kami_user?.id!, sheetName);

        if (!sheet) {
            const sheetCount = await SheetController.countSheetsByUserId(int.kami_user?.id!);

            if (sheetCount >= 30 && int.kami_user?.is_premium === false) {
                return int.reply({
                    content: localization(language, 'sheet|sheet-limit-reached')
                });
            }

            // O nome é validado antes de qualquer botão: nome inválido não
            // chega ao fluxo de confirmação e não precisa de novo clique.
            let confirmedSheetName: string;

            try {
                confirmedSheetName = new Sheet_Name(sheetName).sheet_name;
            } catch (err: any) {
                return int.reply({ content: getSheetNameError(language, err) });
            }

            const tempId = randomUUID();

            const buttonConfirm = new ButtonBuilder()
                .setCustomId(`$a$confirm-new-sheet|${tempId}`)
                .setLabel(localization(language, 'sheet|create-new-sheet-button'))
                .setStyle(ButtonStyle.Success);

            const buttonCancel = new ButtonBuilder()
                .setCustomId(`$a$cancel-new-sheet|${tempId}`)
                .setLabel(localization(language, 'sheet|cancel-new-sheet-button'))
                .setStyle(ButtonStyle.Danger);

            const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(buttonConfirm, buttonCancel);

            const msg = (await int.reply({
                content: localization(language, 'sheet|confirm-new-sheet-message', [
                    {
                        replace: '$sheet$',
                        value: formatSheetNameForDisplay(confirmedSheetName)
                    }
                ]),
                components: [actionRow]
            })) as { id: string; channel_id: string; webhook_id: string };

            actionHandler.registerAction(`$a$confirm-new-sheet|${tempId}`, {
                action: async (comp: Interaction) => {
                    comp.acknowledge();

                    const newSheetName = confirmedSheetName;

                    const newSheet = SheetServices.prepareNewSheet(newSheetName, int.kami_user?.id!);
                    sheet = await SheetController.create(newSheet);

                    sheetNameCache.add(int.kami_user?.id!, sheet.sheet_name, sheet.id);

                    rest.patch(Routes.webhookMessage(int.application_id, comp.token, msg.id), {
                        body: {
                            content: localization(language, 'sheet|new-sheet-created'),
                            components: []
                        },
                        headers: {
                            'Content-Type': 'application/json'
                        }
                    })
                        .catch(err => {
                            logger.logText('ERROR', `Error updating cancel new sheet message: ${err}`);
                        })
                        .then(() => {
                            commands.get('sheet')!.run(int, language);
                        });
                },
                singleUse: true,
                respondOnlyToUserId: int.user.id
            });

            actionHandler.registerAction(`$a$cancel-new-sheet|${tempId}`, {
                action: (comp: Interaction) => {
                    comp.acknowledge();

                    rest.patch(Routes.webhookMessage(int.application_id, comp.token, msg.id), {
                        body: {
                            content: localization(language, 'sheet|new-sheet-cancelled'),
                            components: [
                                {
                                    type: 1,
                                    components: [
                                        buttonConfirm.setDisabled().toJSON(),
                                        buttonCancel.setDisabled().toJSON()
                                    ]
                                }
                            ]
                        },
                        headers: {
                            'Content-Type': 'application/json'
                        }
                    }).catch(err => {
                        logger.logText('ERROR', `Error updating cancel new sheet message: ${err}`);
                    });
                },
                singleUse: true,
                respondOnlyToUserId: int.user.id
            });

            return;
        }

        if (sheet.user_id !== int.kami_user?.id) {
            return int.reply({
                content: localization(language, 'sheet|not-sheet-owner')
            });
        }

        if (sheet.legacy == true) {
            sheet = (await migrateLegacySheet(sheet)) ?? sheet;
        }

        // O tipo nunca é escolhido pelo usuário: editar mantém o tipo atual do
        // atributo e criar sempre gera TEXT. Seção/atributo especiais só existem
        // no site e são bloqueados antes de qualquer validação.
        const editBlock = getEditBlock(sheet, section, attribute);

        if (editBlock.blocked) {
            return int.reply({
                content: localization(
                    language,
                    editBlock.reason === 'special-attribute' ? 'sheet|attribute-edit-on-site' : 'sheet|edit-on-site',
                    [{ replace: '$url$', value: buildSheetSiteUrl(sheet) }]
                )
            });
        }

        const existingAttribute = sheet.attributes.sections
            .find(s => s.name === section)
            ?.attributes.find(a => a.name === attribute);

        const attributeType: Attribute_Type = existingAttribute ? Number(existingAttribute.type) : Attribute_Type.TEXT;

        let validatedSheet = await SheetServices.validateModification(
            sheet,
            attributeType,
            section,
            attribute,
            value
        );

        if (validatedSheet instanceof Array) {
            const errors = new Set<string>();
            for (let err of validatedSheet) {
                errors.add(localization(language, sheetErrorKey(err.field, err.code)));
            }

            if (errors.size < 2) {
                return int.reply({
                    content: localization(language, 'sheet|single-validation-error') + Array.from(errors).join('')
                });
            } else {
                return int.reply({
                    content: localization(language, 'sheet|multiple-validation-errors') + Array.from(errors).join('\n')
                });
            }
        } else {
            // A mudança de tipo não invalida a posição no layout do site:
            // span/rows continuam válidos. Remover a entrada faria a ficha
            // perder o posicionamento configurado no site.
            await SheetController.updateById(sheet.id, validatedSheet);
            // commands.get('sheet_send')!.run(int, language);

            syncSheet({
                sheet: validatedSheet,
                user: int.kami_user,
                language: language
            });

            return await int.reply({
                content: 'Ficha editada com sucesso!'
            });
        }
    },
    async autocomplete(int: Interaction, language: Available_Languages) {
        try {
            const focused = int.data.options?.find(arg => arg.focused === true);

            if (!focused || !focused.name) {
                return int.autocomplete([]);
            }

            const isSheetField = focused.name === 'sheet_name' || focused.name === 'nome_da_ficha';

            // Sem ficha escolhida, nenhum outro campo tem o que sugerir.
            if (!isSheetField && !int.getArgs().get('sheet_name')) {
                return int.autocomplete([]);
            }

            if (focused.name === 'sheet_name') {
                const userId = int.kami_user?.id;

                if (!userId) {
                    return int.autocomplete([]);
                }

                let sheets = sheetNameCache.get(userId);

                if (!sheets) {
                    // O cache é carregado no boot; ainda assim, se estiver vazio
                    // para este usuário, uma consulta preenche o cache e as
                    // próximas teclas ficam locais.
                    const userSheets = await SheetController.getByUserId(userId);

                    if (userSheets) {
                        for (const userSheet of userSheets) {
                            sheetNameCache.upsert(userSheet.user_id, userSheet.id, userSheet.sheet_name);
                        }
                    }

                    sheets = sheetNameCache.get(userId);
                }

                if (sheets) {
                    let sheetNames: Set<string> = new Set();
                    let sheetsNamesArray: { name: string; value: string }[] = [];

                    let search = similaritySearch(int.getArgs().get('sheet_name').value, sheets);

                    for (let s = 0; s < 6; s++) {
                        if (sheetNames.size <= 6 && search.allMatches[s]) {
                            sheetNames.add(search.allMatches[s].value);
                        }
                    }

                    for (let sheet of sheetNames) {
                        sheetsNamesArray.push({
                            name: sheet,
                            value: sheet
                        });
                    }

                    int.autocomplete(sheetsNamesArray);
                } else {
                    int.autocomplete([]);
                }
            } else if (focused.name === 'section') {
                if (int.getArgs().get('sheet_name')) {
                    let sheet = await SheetController.getByUserIdAndSheetName(
                        int.kami_user?.id!,
                        int.getArgs().get('sheet_name').value
                    );

                    if (!sheet) {
                        return int.autocomplete([]);
                    } else {
                        if (sheet.legacy == true) {
                            sheet = (await migrateLegacySheet(sheet)) ?? sheet;
                        }

                        let sections: Map<string, number> = new Map();
                        let sectionsArray: { name: string; value: string }[] = [];

                        for (let section of sheet.attributes.sections) {
                            sections.set(section.name, Number(section.type));
                        }

                        let search = similaritySearch(int.getArgs().get('section').value, Array.from(sections.keys()));

                        for (let s = 0; s < 6; s++) {
                            if (sectionsArray.length <= 6 && search.allMatches[s]) {
                                const sectionName = search.allMatches[s].value;
                                const label = formatSectionChoice(sectionName, sections.get(sectionName)!);

                                if (!label) {
                                    continue;
                                }

                                sectionsArray.push({
                                    name: label,
                                    value: sectionName
                                });
                            }
                        }

                        int.autocomplete(sectionsArray);
                    }
                } else {
                    int.autocomplete([]);
                }
            } else if (focused.name === 'attribute') {
                if (int.getArgs().get('sheet_name')) {
                    let sheet = await SheetController.getByUserIdAndSheetName(
                        int.kami_user?.id!,
                        int.getArgs().get('sheet_name').value
                    );

                    if (!sheet) {
                        return int.autocomplete([]);
                    } else {
                        if (sheet.legacy == true) {
                            sheet = (await migrateLegacySheet(sheet)) ?? sheet;
                        }

                        const sectionName = int.getArgs().get('section')?.value;

                        // Sem seção escolhida não há atributos para sugerir.
                        if (!sectionName) {
                            return int.autocomplete([]);
                        }

                        const section = sheet.attributes.sections.find(s => s.name === sectionName);

                        if (!section) {
                            return int.autocomplete([]);
                        } else {
                            let attributes: Map<string, Attribute_Type> = new Map();

                            for (let attribute of section.attributes) {
                                attributes.set(attribute.name, Number(attribute.type));
                            }

                            let search = similaritySearch(
                                int.getArgs().get('attribute').value,
                                Array.from(attributes.keys())
                            );

                            let autocompleteItems: { name: string; value: string }[] = [];

                            for (let s = 0; s < 6; s++) {
                                const match = search.allMatches[s];

                                if (autocompleteItems.length <= 6 && match) {
                                    const label = formatAttributeChoice(
                                        match.value,
                                        attributes.get(match.value)!
                                    );

                                    if (!label) {
                                        continue;
                                    }

                                    autocompleteItems.push({
                                        name: label,
                                        value: match.value
                                    });
                                }
                            }

                            int.autocomplete(autocompleteItems);
                        }
                    }
                } else {
                    int.autocomplete([]);
                }
            } else if (focused.name === 'value') {
                // O tipo do valor é o do atributo existente: editar nunca troca o
                // tipo e criar sempre gera TEXT, então não há mais escolha de
                // componente (`component_type`) neste comando.
                if (!int.getArgs().get('sheet_name')) {
                    return int.autocomplete([]);
                }

                let sheet = await SheetController.getByUserIdAndSheetName(
                    int.kami_user?.id!,
                    int.getArgs().get('sheet_name').value
                );

                if (!sheet) {
                    return int.autocomplete([]);
                }

                if (sheet.legacy == true) {
                    sheet = (await migrateLegacySheet(sheet)) ?? sheet;
                }

                const sectionName = int.getArgs().get('section')?.value ?? '';
                const attributeName = int.getArgs().get('attribute')?.value ?? '';

                // Sem seção e atributo definidos não há tipo para sugerir valor.
                if (!sectionName || !attributeName) {
                    return int.autocomplete([]);
                }

                // Seção especial ou atributo status/tabela só editam no site.
                if (getEditBlock(sheet, sectionName, attributeName).blocked) {
                    return int.autocomplete([]);
                }

                const focusedAttribute = sheet.attributes.sections
                    .find(s => s.name === sectionName)
                    ?.attributes.find(a => a.name === attributeName);

                if (!focusedAttribute) {
                    return int.autocomplete([]);
                }

                const focusedType = Number(focusedAttribute.type);

                if (focusedType === Attribute_Type.LIST) {
                    let value = int.getArgs().get('value').value;

                    if (value.trim() == '') {
                        return int.autocomplete([
                            {
                                name: 'add: 1 | item de exemplo (adicione um item)',
                                value: 'add: 1 | item de exemplo'
                            },
                            {
                                name: 'del: item de exemplo (remova um item)',
                                value: 'del: item de exemplo'
                            },
                            {
                                name: 'mod item 1: 2 | item de exemplo (edite um item)',
                                value: 'mod item 1: 2 | item de exemplo'
                            }
                        ]);
                    }

                    const listValue = focusedAttribute.value as unknown as
                        | { items?: Array<{ name: string; quantity: number }> }
                        | null
                        | undefined;
                    const listItems = listValue?.items ?? [];

                    let action = similaritySearch(value.split(' ')[0], ['add', 'del', 'mod']).bestMatch.value;

                    if (action == 'add') {
                        let rawQuantity = '';
                        try {
                            rawQuantity = value.split(':')[1].split('|')[0];
                        } catch (err) {
                            rawQuantity = '';
                        }

                        let item = '';
                        try {
                            item = value.split('|')[1].trim();
                        } catch (err) {
                            item = '';
                        }

                        const quantity = parseListQuantity(rawQuantity);

                        // Quantidade digitada inválida (decimal, zero, sinal...):
                        // mostra o formato correto em vez de ecoar o valor.
                        if (rawQuantity.trim() != '' && quantity === null) {
                            return int.autocomplete([
                                {
                                    name: 'Quantidade inteira: add: 1 | Seu item aqui',
                                    value: 'add: 1 | Seu item aqui'
                                }
                            ]);
                        }

                        if (quantity === null) {
                            // Sem quantidade (ou ainda digitando): exemplo com
                            // inteiro positivo, preservando o item já digitado.
                            const exampleItem = item.trim() != '' ? item : 'Seu item aqui';

                            return int.autocomplete([
                                {
                                    name: `Exemplo: add: 1 | ${exampleItem}`,
                                    value: `add: 1 | ${exampleItem}`
                                }
                            ]);
                        } else if (item.trim() == '') {
                            return int.autocomplete([
                                {
                                    name: `add: ${quantity} | Seu item aqui`,
                                    value: `add: ${quantity} |`
                                }
                            ]);
                        } else {
                            return int.autocomplete([
                                {
                                    name: `add: ${quantity} | ${item}`,
                                    value: `add: ${quantity} | ${item}`
                                }
                            ]);
                        }
                    } else if (action == 'del') {
                        let item = '';
                        try {
                            item = value.split(':')[1].trim();
                        } catch (err) {
                            item = '';
                        }

                        if (item.trim() == '') {
                            let autocompleteItems: { name: string; value: string }[] = [];
                            for (let i = 0; i < listItems.length && i <= 10; i++) {
                                autocompleteItems.push({
                                    name: `del: ${listItems[i].name}`,
                                    value: `del: ${listItems[i].name}`
                                });
                            }

                            return int.autocomplete(autocompleteItems);
                        } else {
                            let itemSearch = similaritySearch(
                                item,
                                listItems.map(i => i.name)
                            );

                            let autocompleteItems: { name: string; value: string }[] = [];
                            for (let i = 0; i < 10; i++) {
                                if (itemSearch.allMatches[i]) {
                                    autocompleteItems.push({
                                        name: `del: ${itemSearch.allMatches[i].value}`,
                                        value: `del: ${itemSearch.allMatches[i].value}`
                                    });
                                }
                            }

                            return int.autocomplete(autocompleteItems);
                        }
                    } else if (action == 'mod') {
                        let rawIndex = '';
                        try {
                            rawIndex = value.split('mod item')[1].split(':')[0].trim();
                        } catch (err) {
                            rawIndex = '';
                        }

                        let rawQuantity = '';
                        try {
                            rawQuantity = value.split(':')[1].split('|')[0];
                        } catch (err) {
                            rawQuantity = '';
                        }

                        let item = '';
                        try {
                            item = value.split('|')[1].trim();
                        } catch (err) {
                            item = '';
                        }

                        const index = parseListQuantity(rawIndex);
                        const quantity = parseListQuantity(rawQuantity);

                        // Quantidade digitada inválida: só sugere o formato certo.
                        if (rawQuantity.trim() != '' && quantity === null) {
                            return int.autocomplete([
                                {
                                    name: 'Quantidade inteira: mod item 1: 1 | Elixir',
                                    value: 'mod item 1: 1 | Elixir'
                                }
                            ]);
                        }

                        if (index === null && quantity === null && item.trim() == '') {
                            let autocompleteItems: { name: string; value: string }[] = [];

                            for (let i = 0; i < listItems.length && i <= 10; i++) {
                                let listItem = listItems[i];

                                if (listItem) {
                                    autocompleteItems.push({
                                        name: `mod item ${i + 1}: ${listItem.quantity} | ${listItem.name}`,
                                        value: `mod item ${i + 1}: ${listItem.quantity} | ${listItem.name}`
                                    });
                                }
                            }

                            return int.autocomplete(autocompleteItems);
                        } else if (index !== null && quantity === null && item.trim() == '') {
                            const listItem = listItems[index - 1];

                            if (!listItem) {
                                return int.autocomplete([]);
                            }

                            return int.autocomplete([
                                {
                                    name: `mod item ${index}: ${Number(listItem.quantity)} | ${listItem.name}`,
                                    value: `mod item ${index}: ${Number(listItem.quantity)} | ${listItem.name}`
                                }
                            ]);
                        } else if (index !== null && quantity !== null && item.trim() == '') {
                            const listItem = listItems[index - 1];

                            if (!listItem) {
                                return int.autocomplete([]);
                            }

                            return int.autocomplete([
                                {
                                    name: `mod item ${index}: ${quantity} | ${listItem.name}`,
                                    value: `mod item ${index}: ${quantity} | ${listItem.name}`
                                }
                            ]);
                        } else if (index !== null && quantity !== null && item.trim() != '') {
                            return int.autocomplete([
                                {
                                    name: `mod item ${index}: ${quantity} | ${item}`,
                                    value: `mod item ${index}: ${quantity} | ${item}`
                                }
                            ]);
                        }

                        return int.autocomplete([]);
                    }

                    return int.autocomplete([]);
                }

                if (focusedType === Attribute_Type.BAR) {
                    const attributeValue = focusedAttribute.value as unknown as {
                        actual: number;
                        max: number;
                        min: number;
                        step: number;
                    };

                    if (!attributeValue || attributeValue.actual == undefined) {
                        return int.autocomplete([
                            {
                                name: 'Exemplo: 50/100',
                                value: '50/100'
                            }
                        ]);
                    }

                    let value = int.getArgs().get('value').value;

                    const rawStep = Number(attributeValue.step);
                    const step = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : 1;
                    const actual = Number(attributeValue.actual);

                    if (value.trim() == '') {
                        return int.autocomplete([
                            {
                                name: `+${step}`,
                                value: `+${step}`
                            },
                            {
                                name: `-${step}`,
                                value: `-${step}`
                            },
                            {
                                name: 'Exemplo: 10/100',
                                value: '10/100'
                            }
                        ]);
                    }

                    let action = value[0];
                    let modifier = normalizeDecimal(value.replace(action, ''));

                    if (['+', '-'].includes(action)) {
                        const amount = Number(modifier);

                        if (!isNaN(amount)) {
                            const projected = action === '+' ? actual + amount : actual - amount;

                            return int.autocomplete([
                                {
                                    name: `${projected}/${attributeValue.max}`,
                                    value: `${projected}/${attributeValue.max}`
                                }
                            ]);
                        }
                    } else if (value.search('/') != -1) {
                        return int.autocomplete([
                            {
                                name: `${value}`,
                                value: `${value}`
                            }
                        ]);
                    }

                    return int.autocomplete([
                        {
                            name: `+${step}`,
                            value: `+${step}`
                        },
                        {
                            name: `-${step}`,
                            value: `-${step}`
                        },
                        {
                            name: 'Exemplo: 10/100',
                            value: '10/100'
                        }
                    ]);
                }

                return int.autocomplete([]);
            } else {
                // Campo sem sugestões próprias: responde vazio para não deixar a interação pendente.
                return int.autocomplete([]);
            }
        } catch (err) {
            logger.error(err, { event: 'sheet.autocomplete.error' });

            try {
                await int.autocomplete([]);
            } catch {
                // A resposta pode já ter sido enviada; autocomplete nunca lança.
            }
        }
    }
};
