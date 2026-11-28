import { EmbedBuilder, ButtonBuilder, ActionRowBuilder } from '@discordjs/builders';
import { Interaction } from '../../resources/utils/interaction-handler';
import { localization } from '../../resources/localization';
import config from '../../configs/config';
import { ButtonStyle, Routes } from 'discord-api-types/v10';
import { InteractionResponseFlags } from 'discord-interactions';
import { Attribute_Type, Command_Category, Section_Type } from '../../types/enums';
import sheetNameCache from '../../resources/cache/sheet-name.cache';
import { similaritySearch } from '../../resources/utils/string-similarity';
import SheetController from '../../controllers/sheet.controller';
import rest from '../../configs/rest';
import logger from '../../configs/logger';
import { buildSheetSiteUrl } from '../../resources/utils/sheet-site';
import { sendSiteAccountOnboarding } from '../../resources/utils/sheet-onboarding';
import { deactivateIrtSheets, pruneDeadIrtSheets } from '../../resources/utils/irt';

export type SheetTooComplexReason =
    | 'embeds'
    | 'fields'
    | 'total'
    | 'title'
    | 'description'
    | 'field-name'
    | 'field-value'
    | 'author'
    | 'footer';

export type SheetTooComplexDetails = {
    section?: string;
    attribute?: string;
    count?: number;
    limit?: number;
};

/**
 * A ficha não cabe nos limites do Discord (embeds, fields ou caracteres).
 * O chamador deve avisar o usuário com o motivo e, se houver IRT, desativá-lo
 * em vez de tentar enviar um payload que o Discord vai recusar.
 */
export class SheetTooComplexError extends Error {
    readonly reason: SheetTooComplexReason;
    readonly details?: SheetTooComplexDetails;

    constructor(
        reason: SheetTooComplexReason,
        message?: string,
        details?: SheetTooComplexDetails,
        options?: { cause?: unknown }
    ) {
        super(message ?? `Sheet does not fit Discord limits (${reason})`, options);
        this.name = 'SheetTooComplexError';
        this.reason = reason;
        this.details = details;
    }
}

function toTextAttribute(attribute: { name: string; value: string; type: number; position: number }) {
    let name = `${attribute.name}`;
    let value = `${attribute.value}`;
    let type = Number(attribute.type);
    let position = Number(attribute.position);

    if (type === Attribute_Type.TEXT) {
        if (name.length > 256) {
            return `name|overflow|${position}`;
        } else if (value.length > 1024) {
            return `value|overflow|${position}`;
        }

        return {
            name: name,
            value: value,
            inline: !(value.length > 32)
        };
    } else {
        return false;
    }
}

function toNumberAttribute(attribute: { name: string; value: string; type: number; position: number }) {
    let name = `${attribute.name}`;
    let stringValue = `${attribute.value ?? ''}`;
    let value = Number(attribute.value);
    let type = Number(attribute.type);
    let position = Number(attribute.position);

    if (type === Attribute_Type.NUMBER) {
        if (name.length > 256) {
            return `name|overflow|${position}`;
        } else if (stringValue.length > MAX_FIELD_LENGTH) {
            return `value|overflow|${position}`;
        } else if (!Number.isFinite(value)) {
            return `value|invalid|${position}`;
        }

        return {
            name: name,
            value: stringValue,
            inline: true
        };
    } else {
        return false;
    }
}

function toImageAttribute(attribute: { name: string; value: string; type: number; position: number }) {
    let name = `${attribute.name}`;
    let value = `${attribute.value}`;
    let type = Number(attribute.type);
    let position = Number(attribute.position);

    if (type === Attribute_Type.IMAGE) {
        if (value === 'image') {
            return {
                thumbnail: {
                    url: `${value}`
                }
            };
        } else {
            if (name.length > 256) {
                return `name|overflow|${position}`;
            }

            return {
                name: name,
                value: value,
                inline: true
            };
        }
    } else {
        return false;
    }
}

function toBarAttribute(attribute: Attribute) {
    let name = `${attribute.name}`;
    const rawValue = attribute.value as unknown as
        { max?: number; min?: number; step?: number; actual?: number } | null | undefined;
    let type = Number(attribute.type);
    let position = Number(attribute.position);

    if (type === Attribute_Type.BAR) {
        if (name.length > 256) {
            return `name|overflow|${position}`;
        }

        const actual = Number(rawValue?.actual ?? 0);
        const max = Number(rawValue?.max ?? 0);
        let barValue = `${Number.isFinite(actual) ? actual : 0} / ${Number.isFinite(max) ? max : 0}`;

        if (barValue.length > 1024) {
            return `value|overflow|${position}`;
        }

        return {
            name: name,
            value: barValue,
            inline: true
        };
    } else {
        return false;
    }
}

const MAX_EMBEDS = 10;
const MAX_FIELD_LENGTH = 1024;
const MAX_FIELDS_PER_EMBED = 25;
const MAX_EMBED_TITLE_LENGTH = 256;
const MAX_EMBED_DESCRIPTION_LENGTH = 4096;
const MAX_EMBED_AUTHOR_LENGTH = 256;
const MAX_EMBED_FOOTER_LENGTH = 2048;
const MAX_EMBED_TOTAL_LENGTH = 6000;

/** Limites da tabela horizontal (fase 1). Tabelas maiores viram resumo + link. */
export const TABLE_HORIZONTAL_MAX_COLUMNS = 4;
export const TABLE_HORIZONTAL_MAX_LINE = 60;
export const TABLE_CELL_MAX_HORIZONTAL = 32;
export const TABLE_CELL_MAX_VERTICAL = 96;

/** Tetos de itens exibidos; o restante fica no site (limitação explícita). */
const MAX_STATUS_ITEMS = 32;
const MAX_LIST_ITEMS = 100;

function assertSheetEmbedLimits(embeds: EmbedBuilder[]): number {
    if (embeds.length > MAX_EMBEDS) {
        throw new SheetTooComplexError(
            'embeds',
            `Sheet has ${embeds.length} embeds; Discord allows ${MAX_EMBEDS}`,
            { count: embeds.length, limit: MAX_EMBEDS }
        );
    }

    let totalLength = 0;

    for (const embed of embeds) {
        const data = embed.toJSON();
        const fields = data.fields ?? [];
        const title = data.title ?? '';
        const description = data.description ?? '';
        const authorName = data.author?.name ?? '';
        const footerText = data.footer?.text ?? '';

        if (fields.length > MAX_FIELDS_PER_EMBED) {
            throw new SheetTooComplexError(
                'fields',
                `Embed has ${fields.length} fields; Discord allows ${MAX_FIELDS_PER_EMBED}`,
                { count: fields.length, limit: MAX_FIELDS_PER_EMBED }
            );
        }

        if (title.length > MAX_EMBED_TITLE_LENGTH) {
            throw new SheetTooComplexError('title', `Embed title has ${title.length} characters`, {
                count: title.length,
                limit: MAX_EMBED_TITLE_LENGTH
            });
        }

        if (description.length > MAX_EMBED_DESCRIPTION_LENGTH) {
            throw new SheetTooComplexError('description', `Embed description has ${description.length} characters`, {
                count: description.length,
                limit: MAX_EMBED_DESCRIPTION_LENGTH
            });
        }

        if (authorName.length > MAX_EMBED_AUTHOR_LENGTH) {
            throw new SheetTooComplexError('author', `Embed author has ${authorName.length} characters`, {
                count: authorName.length,
                limit: MAX_EMBED_AUTHOR_LENGTH
            });
        }

        if (footerText.length > MAX_EMBED_FOOTER_LENGTH) {
            throw new SheetTooComplexError('footer', `Embed footer has ${footerText.length} characters`, {
                count: footerText.length,
                limit: MAX_EMBED_FOOTER_LENGTH
            });
        }

        totalLength += title.length + description.length + authorName.length + footerText.length;

        for (const field of fields) {
            const name = field.name ?? '';
            const value = field.value ?? '';

            if (name.length < 1 || name.length > MAX_EMBED_TITLE_LENGTH) {
                throw new SheetTooComplexError('field-name', `Embed field name has ${name.length} characters`, {
                    count: name.length,
                    limit: MAX_EMBED_TITLE_LENGTH
                });
            }

            if (value.length < 1 || value.length > MAX_FIELD_LENGTH) {
                throw new SheetTooComplexError('field-value', `Embed field value has ${value.length} characters`, {
                    count: value.length,
                    limit: MAX_FIELD_LENGTH
                });
            }

            totalLength += name.length + value.length;
        }
    }

    if (totalLength > MAX_EMBED_TOTAL_LENGTH) {
        throw new SheetTooComplexError(
            'total',
            `Sheet has ${totalLength} embed characters; Discord allows ${MAX_EMBED_TOTAL_LENGTH}`,
            { count: totalLength, limit: MAX_EMBED_TOTAL_LENGTH }
        );
    }

    return totalLength;
}

function toTextValue(value: unknown): string {
    return value === null || value === undefined ? '' : String(value);
}

/**
 * Pré-valida os limites que o EmbedBuilder recusaria ao montar título,
 * descrição e author. Sem isso o erro chegava como fallback genérico (motivo
 * 'embeds' sem contagem) e a mensagem não dizia qual campo estourou.
 */
function assertSheetSourceLimits(sheet: Sheet, sections: Sheet_Section[]): void {
    for (const section of sections) {
        if (!section || typeof section !== 'object') {
            continue;
        }

        const title = toTextValue(section.name);

        if (title.length > MAX_EMBED_TITLE_LENGTH) {
            throw new SheetTooComplexError('title', `Section title has ${title.length} characters`, {
                count: title.length,
                limit: MAX_EMBED_TITLE_LENGTH
            });
        }

        const sectionType = Number(section.type);

        if (sectionType === Section_Type.DESCRIPTION) {
            const attributes = Array.isArray(section.attributes) ? section.attributes : [];
            const description = attributes
                .filter(attribute => Number(attribute.type) === Attribute_Type.TEXT)
                .map(attribute => toTextValue(attribute.value).trim())
                .filter(text => text.length > 0)
                .join('\n\n');

            if (description.length > MAX_EMBED_DESCRIPTION_LENGTH) {
                throw new SheetTooComplexError(
                    'description',
                    `Section description has ${description.length} characters`,
                    { count: description.length, limit: MAX_EMBED_DESCRIPTION_LENGTH }
                );
            }
        } else if (sectionType === Section_Type.HEADER) {
            const header = getHeaderInfo(sheet, section);
            const description = header?.subtitle ? toTextValue(header.subtitle.value) : '';

            if (description.length > MAX_EMBED_DESCRIPTION_LENGTH) {
                throw new SheetTooComplexError(
                    'description',
                    `Section description has ${description.length} characters`,
                    { count: description.length, limit: MAX_EMBED_DESCRIPTION_LENGTH }
                );
            }

            const author = header?.title ? toTextValue(header.title.value).trim() : '';

            if (author.length > MAX_EMBED_AUTHOR_LENGTH) {
                throw new SheetTooComplexError('author', `Section author has ${author.length} characters`, {
                    count: author.length,
                    limit: MAX_EMBED_AUTHOR_LENGTH
                });
            }
        }
    }
}

/**
 * O Discord recusa o embed inteiro quando a URL da imagem é inválida. Como o
 * thumbnail é só um extra do render (a ficha completa fica no site), valores
 * que não são http(s) são ignorados em vez de derrubar a sincronização.
 */
function safeImageUrl(value: unknown): string | null {
    const text = toTextValue(value).trim();

    if (!text) {
        return null;
    }

    try {
        const url = new URL(text);

        return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
    } catch {
        return null;
    }
}

/**
 * Neutraliza markdown no rótulo de um link `[label](url)`: `]`, `[`, `(` e `)`
 * fechariam o link e permitiriam injetar uma URL diferente da imagem.
 */
function escapeLinkLabel(label: string): string {
    return `${label}`.replace(/([\[\]()])/g, '\\$1');
}

function truncateLines(lines: string[], maxLength: number): { text: string; count: number; truncated: boolean } {
    let text = '';
    let count = 0;

    for (const line of lines) {
        const next = text.length > 0 ? `${text}\n${line}` : line;

        if (next.length > maxLength) {
            if (text.length === 0) {
                text = `${line.slice(0, Math.max(0, maxLength - 1))}…`;
                count = 1;
            }

            return { text, count, truncated: true };
        }

        text = next;
        count += 1;
    }

    return { text, count, truncated: false };
}

function getHeaderInfo(
    sheet: Sheet,
    section: Sheet_Section
): { title: Attribute | null; subtitle: Attribute | null; image: Attribute | null } | null {
    if (Number(section.type) !== Section_Type.HEADER) {
        return null;
    }

    const entry = sheet.sheet_layout?.sections?.[section.name]?.header;

    if (!entry) {
        return null;
    }

    const attributes = Array.isArray(section.attributes) ? section.attributes : [];
    const byName = new Map(attributes.map(attribute => [attribute.name, attribute]));
    const title = entry.title ? byName.get(entry.title) : undefined;
    const subtitle = entry.subtitle ? byName.get(entry.subtitle) : undefined;
    const image = entry.image ? byName.get(entry.image) : undefined;
    const resolved = {
        title: Number(title?.type) === Attribute_Type.TEXT ? (title ?? null) : null,
        subtitle: Number(subtitle?.type) === Attribute_Type.TEXT ? (subtitle ?? null) : null,
        image: Number(image?.type) === Attribute_Type.IMAGE ? (image ?? null) : null
    };

    if (!resolved.title && !resolved.subtitle && !resolved.image) {
        return null;
    }

    return resolved;
}

export function getSheetSiteUrl(sheet: Sheet): string {
    // O site já trata ficha privada (pede login/senha); o link é sempre útil,
    // mesmo para quem ainda não tem conta.
    return buildSheetSiteUrl(sheet);
}

/**
 * Linha com o botão de link para a ficha no site. O link do author do embed
 * só fica evidente no hover; o botão é o CTA visível de toda resposta de
 * ficha. Botões extras entram na mesma linha (ex.: desativar sincronização).
 */
export function buildSheetLinkRow(
    siteUrl: string,
    language: Available_Languages,
    extraButtons: ButtonBuilder[] = []
): ActionRowBuilder<ButtonBuilder> {
    const linkButton = new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setURL(siteUrl)
        .setLabel(localization(language, 'sheet-send|open-site-button'));

    return new ActionRowBuilder<ButtonBuilder>().addComponents(linkButton, ...extraButtons);
}

const TOO_COMPLEX_REASON_KEYS: Record<SheetTooComplexReason, string> = {
    embeds: 'sheet-send|too-complex-embeds',
    fields: 'sheet-send|too-complex-fields',
    total: 'sheet-send|too-complex-total',
    title: 'sheet-send|too-complex-title',
    description: 'sheet-send|too-complex-description',
    'field-name': 'sheet-send|too-complex-field-name',
    'field-value': 'sheet-send|too-complex-field-value',
    author: 'sheet-send|too-complex-author',
    footer: 'sheet-send|too-complex-footer'
};

/**
 * Mensagem usada quando a ficha não cabe no Discord. Sempre inclui a URL da
 * ficha no site e, quando o erro informa o motivo com contagem real, diz qual
 * limite estourou. Sem contagem/limite não há mensagem específica: o texto
 * genérico evita placeholders soltos ("?").
 */
export function buildSheetTooComplexContent(
    sheet: Sheet,
    language: Available_Languages,
    error?: SheetTooComplexError
): string {
    const url = getSheetSiteUrl(sheet);
    const details = error?.details;

    if (error && details?.count !== undefined && details?.limit !== undefined) {
        const specific = localization(language, TOO_COMPLEX_REASON_KEYS[error.reason], [
            { replace: '$url$', value: url },
            { replace: '$count$', value: details.count },
            { replace: '$limit$', value: details.limit }
        ]);

        if (specific !== 'Localization error') {
            return specific;
        }
    }

    return localization(language, 'sheet-send|too-complex', [{ replace: '$url$', value: url }]);
}

function clipFieldName(name: string, suffix = '', onTruncate?: () => void): string {
    const budget = MAX_EMBED_TITLE_LENGTH - suffix.length;
    const base = name.length > budget ? `${name.slice(0, Math.max(0, budget - 1))}…` : name;

    if (base !== name) {
        onTruncate?.();
    }

    return `${base}${suffix}`;
}

const embedFieldCounts = new WeakMap<object, number>();

/**
 * Conta os fields adicionados por embed antes de chamar o builder. O
 * EmbedBuilder lança um erro genérico no 26º field; assim o chamador recebe
 * um SheetTooComplexError com motivo e contagem.
 */
function addFieldChecked(
    embed: EmbedBuilder,
    field: { name: string; value: string; inline?: boolean }
): void {
    const count = (embedFieldCounts.get(embed) ?? 0) + 1;

    if (count > MAX_FIELDS_PER_EMBED) {
        throw new SheetTooComplexError(
            'fields',
            `Embed has ${count} fields; Discord allows ${MAX_FIELDS_PER_EMBED}`,
            { count, limit: MAX_FIELDS_PER_EMBED }
        );
    }

    embedFieldCounts.set(embed, count);
    embed.addFields(field);
}

/**
 * Adiciona as linhas em um ou mais fields de até 1024 caracteres. Fields
 * vazios são omitidos e, quando há mais de um bloco, o nome recebe (1/2).
 * `onTruncate` é chamado quando uma linha sozinha precisa ser cortada, para o
 * chamador registrar a limitação (aviso + onboarding).
 */
export function addChunkedFields(
    embed: EmbedBuilder,
    name: string,
    lines: string[],
    onTruncate?: () => void
): number {
    const clean = lines.map(line => line.trimEnd()).filter(line => line.length > 0);

    if (clean.length === 0) {
        return 0;
    }

    const chunks: string[] = [];
    let current = '';

    for (const line of clean) {
        if (line.length > MAX_FIELD_LENGTH) {
            if (current.length > 0) {
                chunks.push(current);
                current = '';
            }

            chunks.push(`${line.slice(0, MAX_FIELD_LENGTH - 1)}…`);
            onTruncate?.();
            continue;
        }

        const next = current.length > 0 ? `${current}\n${line}` : line;

        if (next.length > MAX_FIELD_LENGTH) {
            chunks.push(current);
            current = line;
        } else {
            current = next;
        }
    }

    if (current.length > 0) {
        chunks.push(current);
    }

    chunks.forEach((chunk, index) => {
        const suffix = chunks.length > 1 ? ` (${index + 1}/${chunks.length})` : '';

        addFieldChecked(embed, {
            name: clipFieldName(name, suffix, onTruncate),
            value: chunk,
            inline: false
        });
    });

    return chunks.length;
}

function addStatusAttribute(
    embed: EmbedBuilder,
    attribute: Attribute,
    language: Available_Languages,
    onTruncate?: () => void
): { found: boolean; truncated: boolean } {
    const value = attribute.value as Sheet_Status_Value;
    const items = Array.isArray(value?.items) ? value.items : [];

    if (items.length === 0) {
        return { found: false, truncated: false };
    }

    const visible = items.slice(0, MAX_STATUS_ITEMS);
    const lines = visible.map(item => {
        const state = localization(language, item.active ? 'sheet-send|status-active' : 'sheet-send|status-inactive');
        const name = toTextValue(item.name).replace(/\r?\n/g, ' ');

        return `${item.active ? '●' : '○'} ${name} (${state})`;
    });

    addChunkedFields(embed, attribute.name, lines, onTruncate);

    return { found: true, truncated: items.length > MAX_STATUS_ITEMS };
}

function sanitizeTableCell(cell: unknown, maxLength: number, onTruncate?: () => void): string {
    // Dentro de code block, ` fecharia o bloco e | quebraria a coluna: troca os
    // dois por equivalentes visuais antes de cortar o tamanho.
    let text = toTextValue(cell)
        .replace(/\r?\n/g, ' ')
        .replace(/`/g, "'")
        .replace(/\|/g, '¦')
        .trim();

    if (text.length > maxLength) {
        text = `${text.slice(0, Math.max(0, maxLength - 1))}…`;
        onTruncate?.();
    }

    return text;
}

/**
 * Tabela fase 1: só na horizontal e só até 4 colunas/linha curta. Fora disso
 * o embed mostra um resumo com contagem + link; a tabela completa fica no site.
 * Retorna `true` quando o render precisou de mais de um bloco ou omitiu linhas.
 */
function addTableAttribute(
    embed: EmbedBuilder,
    attribute: Attribute,
    language: Available_Languages,
    siteUrl: string,
    onTruncate?: () => void
): { found: boolean; wide: boolean; split: boolean } {
    const value = attribute.value as Sheet_Table_Value;
    const columns = Array.isArray(value?.columns) ? value.columns.map(column => toTextValue(column)) : [];
    const rows = Array.isArray(value?.rows) ? value.rows : [];

    if (columns.length === 0) {
        return { found: false, wide: false, split: false };
    }

    const cellLength = TABLE_CELL_MAX_HORIZONTAL;
    const header = columns.map(column => sanitizeTableCell(column, cellLength, onTruncate)).join(' | ');
    const renderedRows = rows.map(row =>
        columns
            .map((_, index) => sanitizeTableCell(Array.isArray(row) ? row[index] : '', cellLength, onTruncate))
            .join(' | ')
    );
    const tooWide =
        columns.length > TABLE_HORIZONTAL_MAX_COLUMNS ||
        header.length > TABLE_HORIZONTAL_MAX_LINE ||
        renderedRows.some(line => line.length > TABLE_HORIZONTAL_MAX_LINE);

    if (tooWide) {
        addFieldChecked(embed, {
            name: clipFieldName(attribute.name, '', onTruncate),
            value: localization(language, 'sheet-send|table-summary', [
                { replace: '$columns$', value: columns.length },
                { replace: '$rows$', value: rows.length },
                { replace: '$url$', value: `[${localization(language, 'sheet-send|site-open')}](${siteUrl})` }
            ]),
            inline: false
        });

        return { found: true, wide: true, split: false };
    }

    if (renderedRows.length === 0) {
        addFieldChecked(embed, {
            name: clipFieldName(attribute.name, '', onTruncate),
            value: ['```', header, '```'].join('\n'),
            inline: false
        });

        return { found: true, wide: false, split: false };
    }

    const fenceReserve = ('```\n' + header + '\n```').length + 1;
    const bodyBudget = MAX_FIELD_LENGTH - fenceReserve;
    const chunks: string[][] = [];
    let current: string[] = [];
    let used = 0;

    for (const line of renderedRows) {
        const cost = line.length + 1;

        if (used + cost > bodyBudget && current.length > 0) {
            chunks.push(current);
            current = [];
            used = 0;
        }

        current.push(line);
        used += cost;
    }

    if (current.length > 0) {
        chunks.push(current);
    }

    let omitted = 0;
    // Reserva espaço para a nota de linhas omitidas e para o field de
    // limitações ("Exibição limitada"), que entram no mesmo embed.
    const maxChunks = MAX_FIELDS_PER_EMBED - 2;

    if (chunks.length > maxChunks) {
        omitted = chunks.slice(maxChunks).reduce((total, chunk) => total + chunk.length, 0);
        chunks.length = maxChunks;
    }

    chunks.forEach((chunk, index) => {
        const suffix = chunks.length > 1 ? ` (${index + 1}/${chunks.length})` : '';

        addFieldChecked(embed, {
            name: clipFieldName(attribute.name, suffix, onTruncate),
            value: ['```', header, ...chunk, '```'].join('\n'),
            inline: false
        });
    });

    if (omitted > 0) {
        addFieldChecked(embed, {
            name: clipFieldName(attribute.name, '', onTruncate),
            value: localization(language, 'sheet-send|table-omitted', [
                { replace: '$count$', value: omitted },
                { replace: '$url$', value: `[${localization(language, 'sheet-send|site-open')}](${siteUrl})` }
            ]),
            inline: false
        });
    }

    return { found: true, wide: false, split: chunks.length > 1 || omitted > 0 };
}

function addGalleryAttribute(
    embed: EmbedBuilder,
    section: Sheet_Section,
    language: Available_Languages,
    onTruncate?: () => void
): { added: boolean; extra: number } {
    const images = section.attributes
        .filter(attribute => Number(attribute.type) === Attribute_Type.IMAGE)
        .map(attribute => ({ attribute, url: safeImageUrl(attribute.value) }))
        .filter((image): image is { attribute: Attribute; url: string } => image.url !== null);

    if (images.length === 0) {
        return { added: false, extra: 0 };
    }

    // A primeira imagem vira thumbnail; as demais viram links divididos.
    embed.setThumbnail(images[0].url);

    const lines = images.slice(1).map((image, index) => {
        const label = image.attribute.name || `Imagem ${index + 2}`;

        return `[${escapeLinkLabel(label)}](${image.url})`;
    });

    if (lines.length > 0) {
        addChunkedFields(embed, localization(language, 'sheet-send|gallery-title'), lines, onTruncate);
    }

    return { added: true, extra: images.length - 1 };
}

function buildLimitedField(
    features: string[],
    language: Available_Languages,
    siteUrl: string
): { field: { name: string; value: string; inline: boolean }; truncated: boolean } | null {
    const unique = [...new Set(features.filter(Boolean))];

    if (unique.length === 0) {
        return null;
    }

    const linkLabel = localization(language, 'sheet-send|site-open');
    const header = localization(language, 'sheet-send|limited-description', [
        { replace: '$url$', value: `[${linkLabel}](${siteUrl})` }
    ]);
    const value = truncateLines([header, ...unique], MAX_FIELD_LENGTH);

    return {
        field: {
            name: localization(language, 'sheet-send|limited-title'),
            value: value.text,
            inline: false
        },
        truncated: value.truncated
    };
}

export default {
    ownerOnly: false,
    commandNames: {
        'pt-br': 'ficha_enviar',
        'en-us': 'sheet_send'
    },
    fullNames: {
        'pt-br': 'Enviar Ficha',
        'en-us': 'Sheet Send'
    },
    descriptions: {
        'pt-br': 'Envia uma ficha já criada em forma de embed.',
        'en-us': "Sends a sheet already as a Discord's embed"
    },
    arguments: {
        'pt-br': [
            {
                name: 'nome_da_ficha',
                description: 'Nome da ficha que deseja enviar.',
                type: 'STRING',
                required: true,
                autocomplete: true
            },
            {
                name: 'opções',
                description: 'Opções para a mensagem que a ficha será enviada.',
                type: 'STRING',
                required: false,
                choices: [
                    {
                        name: 'Manter mensagem sincronizada com a ficha',
                        return: 'sync'
                    }
                ]
            }
        ],
        'en-us': [
            {
                name: 'sheet_name',
                description: 'The name of the sheet you want to send.',
                type: 'STRING',
                required: true,
                autocomplete: true
            },
            {
                name: 'options',
                description: 'Options for the message that the sheet will be sent.',
                type: 'STRING',
                required: false,
                choices: [
                    {
                        name: 'Keep message synchronized with the sheet',
                        return: 'sync'
                    }
                ]
            }
        ]
    },
    type: 1,
    category: Command_Category.SHEET_SEND,
    doNotAcknowledge: true,
    run: async (int: Interaction, language: Available_Languages) => {
        const sheetName = int.getArgs().get('sheet_name').value;
        const syncRequested = int.getArgs().get('options')?.value === 'sync';
        const keepSync = syncRequested && int.hasGuildInstall();

        if (keepSync) {
            await int.acknowledge();
        } else {
            await int.acknowledge(int.kami_user?.secret_send);
        }

        const sheet = await SheetController.getByUserIdAndSheetName(int.kami_user?.id!, sheetName);

        if (!sheet) {
            return int.reply({
                content: localization(language, 'sheet-send|sheet-not-found', [
                    { replace: '$sheet$', value: sheetName }
                ])
            });
        }

        sheet.user = int.kami_user!;

        const siteUrl = getSheetSiteUrl(sheet);

        let render: SheetRender;

        try {
            render = createSheetRender(sheet, language);
        } catch (err) {
            if (err instanceof SheetTooComplexError) {
                const content = buildSheetTooComplexContent(sheet, language, err);

                logger.warn('Sheet is too complex for Discord.', {
                    event: 'sheet.render.too_complex',
                    sheet_id: sheet.id,
                    reason: err.reason,
                    count: err.details?.count,
                    limit: err.details?.limit
                });

                // Se a ficha já tinha mensagens sincronizadas, elas não podem
                // continuar apontando para uma ficha que não cabe no Discord.
                try {
                    const irtSheets = (await SheetController.getIrtSheetBySheetId(sheet.id)) ?? [];

                    if (irtSheets.length > 0) {
                        await deactivateIrtSheets(irtSheets, { content });
                    }
                } catch (deactivateError) {
                    logger.error(deactivateError, {
                        event: 'sheet.send.too_complex_deactivate_failed',
                        sheet_id: sheet.id
                    });
                }

                await int.reply({ content, components: [buildSheetLinkRow(siteUrl, language)] });
                await sendSiteAccountOnboarding(int, sheet, language, { blocked: true });

                return;
            }

            throw err;
        }

        if (render.limitations.truncated) {
            logger.info('Sheet render is limited on Discord.', {
                event: 'sheet.render.limited',
                sheet_id: sheet.id,
                count: render.limitations.reasons.length,
                total_length: render.limitations.totalLength
            });
        }

        const embeds = render.embeds;

        if (keepSync) {
            const irtLimit = int.kami_user?.is_premium ? null : 3;
            let irtSheetCount = await SheetController.countIrtSheetBySheetId(sheet.id);

            if (irtLimit !== null && irtSheetCount >= irtLimit) {
                // Mensagens apagadas manualmente deixam links "zumbis" que
                // ocupam o limite para sempre. Antes de recusar, confere se
                // as mensagens ainda existem.
                await pruneDeadIrtSheets(sheet.id);
                irtSheetCount = await SheetController.countIrtSheetBySheetId(sheet.id);

                if (irtSheetCount >= irtLimit) {
                    return int.reply({
                        content: localization(language, 'sheet-send|irt-limit-reached')
                    });
                }
            }

            const msg = (await int.reply({
                embeds: embeds,
                components: [buildSheetLinkRow(siteUrl, language)]
            })) as { id: string; channel_id?: string; webhook_id: string };
            const channelId = msg.channel_id ?? int.channel_id;

            await sendSiteAccountOnboarding(int, sheet, language, {
                limited: render.limitations.truncated
            });

            let createResult: 'created' | 'limit';

            try {
                createResult = await SheetController.createIrtSheetWithLimit(
                    int.kami_user?.id!,
                    sheet.id,
                    msg.id,
                    channelId,
                    irtLimit
                );
            } catch (err) {
                // A ficha já foi publicada neste ponto. Sem o vínculo, a
                // mensagem fica sem sincronização e sem botão: o erro sobe
                // para a rota e vira um aviso genérico por cima do embed. O
                // usuário é avisado em privado e a ficha continua no canal.
                logger.error(err, {
                    event: 'sheet.send.irt_link_failed',
                    sheet_id: sheet.id,
                    channel_id: channelId,
                    msg_id: msg.id
                });

                await int
                    .followUp({
                        content: localization(language, 'sheet-send|irt-link-failed'),
                        flags: InteractionResponseFlags.EPHEMERAL
                    })
                    .catch(noticeError => {
                        logger.error(noticeError, {
                            event: 'sheet.send.irt_link_notice_failed',
                            sheet_id: sheet.id,
                            msg_id: msg.id
                        });
                    });

                return;
            }

            if (createResult === 'limit') {
                await rest
                    .patch(Routes.channelMessage(channelId, msg.id), {
                        body: {
                            content: localization(language, 'sheet-send|irt-limit-reached'),
                            embeds: [],
                            components: []
                        },
                        headers: {
                            'Content-Type': 'application/json'
                        }
                    })
                    .catch(err => {
                        logger.error(err, {
                            event: 'sheet.send.irt_limit_notice_failed',
                            sheet_id: sheet.id,
                            msg_id: msg.id
                        });
                    });

                return;
            }

            const deactivateIrtButton = new ButtonBuilder()
                .setCustomId(`deactivate-irt|${msg.id}`)
                .setLabel(localization(language, 'sheet-send|deactivate-irt-button'))
                .setStyle(ButtonStyle.Secondary);

            // Link da ficha e desativar na mesma linha: a sincronização
            // substitui os componentes enviados no reply.
            const actionRow = buildSheetLinkRow(siteUrl, language, [deactivateIrtButton]);

            await rest
                .patch(Routes.channelMessage(channelId, msg.id), {
                    body: {
                        components: [actionRow]
                    },
                    headers: {
                        'Content-Type': 'application/json'
                    }
                })
                .catch(err => {
                    // O vínculo continua válido: a mensagem segue sincronizando
                    // e o usuário pode desativar a sincronização pelo comando.
                    logger.error(err, {
                        event: 'sheet.send.irt_button_failed',
                        sheet_id: sheet.id,
                        msg_id: msg.id
                    });
                });
        } else {
            await int.reply({
                ...(syncRequested
                    ? {
                          content: localization(language, 'sheet-send|sync-only-guild')
                      }
                    : {}),
                embeds: embeds,
                components: [buildSheetLinkRow(siteUrl, language)]
            });

            await sendSiteAccountOnboarding(int, sheet, language, {
                limited: render.limitations.truncated
            });
        }
    },
    autocomplete(int: Interaction, language: Available_Languages) {
        const focused = int.data.options?.find(arg => arg.focused === true);

        // Só o campo da ficha tem sugestões; qualquer outro campo responde vazio.
        if (!focused || !focused.name || (focused.name !== 'sheet_name' && focused.name !== 'nome_da_ficha')) {
            return int.autocomplete([]);
        }

        const sheets = sheetNameCache.get(int.kami_user?.id!);

        if (sheets) {
            let sheetNames: Set<string> = new Set();
            let sheetsNamesArray: { name: string; value: string }[] = [];

            let search = similaritySearch(focused.value, sheets);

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
    }
};

function createSheetEmbedInternal(sheet: Sheet, language: Available_Languages) {
    const embeds: EmbedBuilder[] = [];
    const limitedFeatures: string[] = [];
    const legacyDescription = { value: '' };
    const siteUrl = getSheetSiteUrl(sheet);
    const pendingImageLinks = new Map<EmbedBuilder, string[]>();

    if (sheet.legacy === true) {
        const rawLegacyAttributes = sheet.attributes as unknown;
        const legacyAttributes =
            rawLegacyAttributes && typeof rawLegacyAttributes === 'object' && !Array.isArray(rawLegacyAttributes)
                ? (rawLegacyAttributes as Record<string, string | number>)
                : {};
        const attributeListSize = Object.keys(legacyAttributes).length;
        const sectionListSize = Math.max(1, Math.ceil(attributeListSize / 25));
        const sections: Sheet_Section[] = [];

        for (let s = 0; s < sectionListSize; s++) {
            sections.push({
                name: `Info ${s + 1}`,
                attributes: [],
                position: s,
                type: Section_Type.STANDARD
            });
        }

        let absolutePosition = 0;
        let sectionPosition = 0;
        let section = 0;

        for (const attributeName of Object.keys(legacyAttributes)) {
            if (sectionPosition >= 25) {
                sectionPosition = 0;
                section++;
            }

            const value = legacyAttributes[attributeName];

            sections[section].attributes.push({
                name: attributeName,
                value: value,
                type: isNaN(Number(value)) ? Attribute_Type.TEXT : Attribute_Type.NUMBER,
                position: absolutePosition
            });

            absolutePosition++;
            sectionPosition++;
        }

        sheet = {
            ...sheet,
            attributes: { sections },
            sheet_layout: null,
            legacy: true
        };
    }

    const rawSections = (sheet.attributes as { sections?: unknown } | null | undefined)?.sections;
    const sections: Sheet_Section[] = Array.isArray(rawSections) ? (rawSections as Sheet_Section[]) : [];

    assertSheetSourceLimits(sheet, sections);

    const addStandardAttribute = (embed: EmbedBuilder, attribute: Attribute): void => {
        let processedAttribute: false | string | { name: string; value: string; inline?: boolean } = false;

        if (Number(attribute.type) === Attribute_Type.LIST) {
            const listValue = attribute.value as unknown as { items?: { name: string; quantity: string | number }[] };
            const items = Array.isArray(listValue?.items) ? listValue.items : [];
            const visible = items.slice(0, MAX_LIST_ITEMS);
            const lines =
                visible.length > 0
                    ? visible.map(item =>
                          `${toTextValue(item.name).replace(/\r?\n/g, ' ')} ×${toTextValue(item.quantity)}`
                      )
                    : ['—'];

            if (items.length > MAX_LIST_ITEMS) {
                limitedFeatures.push(localization(language, 'sheet-send|list-truncated'));
            }

            addChunkedFields(embed, attribute.name, lines, () => {
                limitedFeatures.push(localization(language, 'sheet-send|list-truncated'));
            });

            return;
        }

        switch (Number(attribute.type)) {
            case Attribute_Type.TEXT:
                // @ts-ignore
                processedAttribute = toTextAttribute(attribute);
                break;
            case Attribute_Type.NUMBER:
                // @ts-ignore
                processedAttribute = toNumberAttribute(attribute);
                break;
            case Attribute_Type.IMAGE:
                // @ts-ignore
                processedAttribute = toImageAttribute(attribute);
                break;
            case Attribute_Type.LIST:
                // LIST é tratada acima, com chunking próprio.
                return;
            case Attribute_Type.BAR:
                // @ts-ignore
                processedAttribute = toBarAttribute(attribute);
                break;
            default:
                limitedFeatures.push(
                    localization(language, 'sheet-send|missing-attribute', [
                        { replace: '$attribute$', value: attribute.name }
                    ])
                );
                return;
        }

        if (processedAttribute === false) {
            limitedFeatures.push(
                localization(language, 'sheet-send|missing-attribute', [
                    { replace: '$attribute$', value: attribute.name }
                ])
            );
            return;
        }

        if (typeof processedAttribute === 'string') {
            const [local, reason, position] = processedAttribute.split('|');
            const key =
                local === 'name'
                    ? 'sheet-send|name-overflow'
                    : reason === 'invalid'
                      ? 'sheet-send|value-invalid'
                      : 'sheet-send|value-overflow';

            addFieldChecked(embed, {
                name: 'Erro',
                value: localization(language, key, [{ replace: '$position$', value: position }])
            });
            return;
        }

        if (sheet.legacy && typeof processedAttribute === 'object') {
            if (processedAttribute.name === 'descricao') {
                legacyDescription.value = processedAttribute.value;
                return;
            }

            if (processedAttribute.name === 'imagem') {
                const thumbnail = safeImageUrl(processedAttribute.value);

                if (thumbnail) {
                    embed.setThumbnail(thumbnail);
                }

                return;
            }
        }

        if (Number(attribute.type) === Attribute_Type.IMAGE) {
            // @ts-ignore
            const thumbnail = safeImageUrl(processedAttribute.thumbnail?.url ?? processedAttribute.value);

            if (!thumbnail) {
                limitedFeatures.push(
                    localization(language, 'sheet-send|missing-attribute', [
                        { replace: '$attribute$', value: attribute.name }
                    ])
                );
            } else if (embed.toJSON().thumbnail?.url) {
                // A primeira imagem vira thumbnail; as seguintes vão para um
                // field de links para não sumirem do render.
                const links = pendingImageLinks.get(embed) ?? [];
                const label = attribute.name || `Imagem ${links.length + 2}`;

                links.push(`[${escapeLinkLabel(label)}](${thumbnail})`);
                pendingImageLinks.set(embed, links);
            } else {
                embed.setThumbnail(thumbnail);
            }

            return;
        }

        addFieldChecked(embed, processedAttribute);
    };

    for (const rawSection of sections) {
        if (!rawSection || typeof rawSection !== 'object') {
            continue;
        }

        const section: Sheet_Section = {
            ...rawSection,
            attributes: Array.isArray(rawSection.attributes) ? rawSection.attributes : []
        };
        const embed = new EmbedBuilder();
        const sectionType = Number(section.type);
        embed.setTitle(section.name);
        embed.setColor(parseInt(config.EMBED_COLOR));

        if (sectionType === Section_Type.DESCRIPTION) {
            const texts = section.attributes
                .filter(attribute => Number(attribute.type) === Attribute_Type.TEXT)
                .map(attribute => toTextValue(attribute.value).trim())
                .filter(text => text.length > 0);

            embed.setDescription(texts.length > 0 ? texts.join('\n\n') : localization(language, 'sheet-send|empty-section'));
        } else if (sectionType === Section_Type.HEADER) {
            const header = getHeaderInfo(sheet, section);

            if (header?.subtitle) {
                embed.setDescription(toTextValue(header.subtitle.value));
            }

            if (header?.image) {
                const thumbnail = safeImageUrl(header.image.value);

                if (thumbnail) {
                    embed.setThumbnail(thumbnail);
                }
            }

            const headerNames = new Set(
                [header?.title?.name, header?.subtitle?.name, header?.image?.name].filter(Boolean) as string[]
            );

            for (const attribute of section.attributes) {
                if (!headerNames.has(attribute.name)) {
                    addStandardAttribute(embed, attribute);
                }
            }
        } else if (sectionType === Section_Type.STATUS) {
            const statusAttribute = section.attributes.find(
                attribute => Number(attribute.type) === Attribute_Type.STATUS
            );
                const status = statusAttribute
                ? addStatusAttribute(embed, statusAttribute, language, () => {
                      limitedFeatures.push(localization(language, 'sheet-send|status-truncated'));
                  })
                : { found: false, truncated: false };

            if (status.found) {
                if (status.truncated) {
                    limitedFeatures.push(localization(language, 'sheet-send|status-truncated'));
                }
            } else {
                embed.setDescription(localization(language, 'sheet-send|empty-section'));
            }
        } else if (sectionType === Section_Type.GALLERY) {
            const gallery = addGalleryAttribute(embed, section, language, () => {
                limitedFeatures.push(localization(language, 'sheet-send|field-truncated'));
            });

            if (gallery.added) {
                if (gallery.extra > 0) {
                    limitedFeatures.push(
                        localization(language, 'sheet-send|gallery-more', [
                            { replace: '$count$', value: gallery.extra }
                        ])
                    );
                }
            } else {
                embed.setDescription(localization(language, 'sheet-send|empty-section'));
            }
        } else if (sectionType === Section_Type.TABLE) {
            const tableAttribute = section.attributes.find(
                attribute => Number(attribute.type) === Attribute_Type.TABLE
            );
            const table = tableAttribute
                ? addTableAttribute(embed, tableAttribute, language, siteUrl, () => {
                      limitedFeatures.push(localization(language, 'sheet-send|field-truncated'));
                  })
                : { found: false, wide: false, split: false };

            if (table.found) {
                if (table.wide) {
                    limitedFeatures.push(localization(language, 'sheet-send|table-truncated'));
                } else if (table.split) {
                    limitedFeatures.push(localization(language, 'sheet-send|table-split'));
                }
            } else {
                embed.setDescription(localization(language, 'sheet-send|empty-section'));
            }
        } else if (sectionType === Section_Type.STANDARD) {
            for (const attribute of section.attributes) {
                addStandardAttribute(embed, attribute);
            }
        } else {
            limitedFeatures.push(
                localization(language, 'sheet-send|unknown-section', [
                    { replace: '$section$', value: section.name }
                ])
            );

            for (const attribute of section.attributes) {
                addStandardAttribute(embed, attribute);
            }
        }

        const imageLinks = pendingImageLinks.get(embed);

        if (imageLinks && imageLinks.length > 0) {
            addChunkedFields(embed, localization(language, 'sheet-send|gallery-title'), imageLinks, () => {
                limitedFeatures.push(localization(language, 'sheet-send|field-truncated'));
            });
            pendingImageLinks.delete(embed);
        }

        embeds.push(embed);
    }

    if (legacyDescription.value) {
        const descriptionEmbed = new EmbedBuilder();
        descriptionEmbed.setTitle(localization(language, 'sheet-send|description'));
        descriptionEmbed.setDescription(legacyDescription.value);
        descriptionEmbed.setColor(parseInt(config.EMBED_COLOR));

        embeds.push(descriptionEmbed);
    }

    if (embeds.length === 0) {
        embeds.push(
            new EmbedBuilder()
                .setTitle(sheet.sheet_name)
                .setDescription(localization(language, 'sheet-send|empty-sheet'))
                .setColor(parseInt(config.EMBED_COLOR))
        );
    }

    if (embeds.length > MAX_EMBEDS) {
        const omitted = embeds.length - (MAX_EMBEDS - 1);
        const summary = new EmbedBuilder()
            .setTitle(localization(language, 'sheet-send|more-sections-title'))
            .setDescription(
                localization(language, 'sheet-send|more-sections', [{ replace: '$count$', value: omitted }])
            )
            .setColor(parseInt(config.EMBED_COLOR));

        embeds.splice(MAX_EMBEDS - 1, embeds.length - (MAX_EMBEDS - 1), summary);

        // O resumo diz quantas seções ficaram de fora, mas o bloco de
        // limitações é o que o onboarding usa para saber que houve corte.
        limitedFeatures.push(
            localization(language, 'sheet-send|more-sections', [{ replace: '$count$', value: omitted }])
        );
    }

    const limitedField = buildLimitedField(limitedFeatures, language, siteUrl);
    const reasons = [...new Set(limitedFeatures.filter(Boolean))];

    if (limitedField) {
        addFieldChecked(embeds[0], limitedField.field);

        if (limitedField.truncated) {
            // O próprio bloco de limitações foi cortado; sem o motivo a ficha
            // ficaria silenciosamente incompleta (sem aviso/onboarding).
            reasons.push(localization(language, 'sheet-send|field-truncated'));
        }
    }

    if (sheet.legacy) {
        let username = '';

        if (sheet.user?.username != null) {
            username = sheet.user.username;
        } else if (sheet.user?.discord_id != null) {
            // @ts-ignore
            username = `ID: ${sheet.user.discord_id}`;
        } else {
            username = localization(language, 'sheet-send|unknown-user');
        }

        embeds[0].setTitle(
            localization(language, 'sheet-send|title-legacy', [
                { replace: '$sheet$', value: sheet.sheet_name },
                { replace: '$username$', value: username }
            ])
        );
    } else {
        const firstSection = sections.find(section => section && typeof section === 'object');

        embeds[0].setTitle(
            localization(language, 'sheet-send|title', [
                { replace: '$section$', value: firstSection?.name ?? sheet.sheet_name },
                { replace: '$sheet$', value: sheet.sheet_name },
                {
                    replace: '$username$',
                    value: sheet.user?.username ?? localization(language, 'sheet-send|unknown-user')
                }
            ])
        );
    }

    if (siteUrl) {
        const firstSection = sections.find(section => section && typeof section === 'object');
        const header = firstSection ? getHeaderInfo(sheet, firstSection) : null;
        const authorName = header?.title ? toTextValue(header.title.value).trim() : '';

        embeds[0].setAuthor({
            name: authorName || sheet.sheet_name,
            url: siteUrl
        });
    }

    return { embeds, reasons: [...new Set(reasons.filter(Boolean))] };
}

export type SheetRenderLimitations = {
    truncated: boolean;
    reasons: string[];
    totalLength: number;
};

export type SheetRender = {
    embeds: EmbedBuilder[];
    limitations: SheetRenderLimitations;
};

function createSheetRenderInternal(sheet: Sheet, language: Available_Languages): {
    embeds: EmbedBuilder[];
    reasons: string[];
} {
    try {
        return createSheetEmbedInternal(sheet, language);
    } catch (err) {
        if (err instanceof SheetTooComplexError) {
            throw err;
        }

        // O EmbedBuilder lança para título/author/description/fields fora dos
        // limites do Discord. Sem saber qual campo, tratamos como embed geral;
        // o chamador ainda recebe motivo + link no site.
        throw new SheetTooComplexError('embeds', 'Sheet does not fit Discord embed limits', undefined, {
            cause: err
        });
    }
}

export function createSheetRender(sheet: Sheet, language: Available_Languages): SheetRender {
    const render = createSheetRenderInternal(sheet, language);
    const totalLength = assertSheetEmbedLimits(render.embeds);

    return {
        embeds: render.embeds,
        limitations: {
            truncated: render.reasons.length > 0,
            reasons: render.reasons,
            totalLength
        }
    };
}

function createSheetEmbed(sheet: Sheet, language: Available_Languages): EmbedBuilder[] {
    return createSheetRender(sheet, language).embeds;
}

export { createSheetEmbed };
