import { Attribute_Type, Section_Type } from '../../types/enums';

const ATTRIBUTE_TYPE_LABELS: Record<number, string> = {
    [Attribute_Type.TEXT]: 'Texto',
    [Attribute_Type.NUMBER]: 'Número',
    [Attribute_Type.IMAGE]: 'Imagem',
    [Attribute_Type.LIST]: 'Lista',
    [Attribute_Type.BAR]: 'Barra de progresso',
    [Attribute_Type.STATUS]: 'Status',
    [Attribute_Type.TABLE]: 'Tabela'
};

// O Discord recusa choice com `name` ou `value` acima de 100 caracteres.
const CHOICE_LIMIT = 100;
const TRUNCATION_MARK = '…';

/**
 * Junta o nome base ao sufixo decorativo respeitando o limite do Discord.
 * Quando não cabe, o nome base é cortado e termina em `…`; o sufixo é
 * preservado para não esconder o aviso de "Somente site".
 */
function fitChoiceName(name: string, suffix: string): string {
    const full = `${name}${suffix}`;

    if (full.length <= CHOICE_LIMIT) {
        return full;
    }

    const available = CHOICE_LIMIT - suffix.length - TRUNCATION_MARK.length;

    if (available < 1) {
        return `${full.slice(0, CHOICE_LIMIT - TRUNCATION_MARK.length)}${TRUNCATION_MARK}`;
    }

    return `${name.slice(0, available).trimEnd()}${TRUNCATION_MARK}${suffix}`;
}

/**
 * Rótulo de autocomplete de seção. O `value` continua sendo o nome cru; a
 * decoração vive só no `name` e existe para avisar que a seção só edita no site.
 * Retorna `null` quando o nome cru não cabe no `value` do Discord (>100).
 */
export function formatSectionChoice(name: string, sectionType: number): string | null {
    if (name.length > CHOICE_LIMIT) {
        return null;
    }

    const suffix = Number(sectionType) !== Section_Type.STANDARD ? ' | Somente site' : '';

    return fitChoiceName(name, suffix);
}

/**
 * Rótulo de autocomplete de atributo: sempre mostra o tipo e marca status/tabela
 * como somente site, que é o mesmo critério de bloqueio do submit. Retorna
 * `null` quando o nome cru não cabe no `value` do Discord (>100).
 */
export function formatAttributeChoice(name: string, attrType: number): string | null {
    if (name.length > CHOICE_LIMIT) {
        return null;
    }

    const type = Number(attrType);
    const label = ATTRIBUTE_TYPE_LABELS[type] ?? ATTRIBUTE_TYPE_LABELS[Attribute_Type.TEXT];
    const special = type === Attribute_Type.STATUS || type === Attribute_Type.TABLE;

    return fitChoiceName(name, ` | ${label}${special ? ' | Somente site' : ''}`);
}

/**
 * Corta um `name` de choice qualquer para o limite do Discord. O `value`
 * continua intacto (chamadas com value >100 devem omitir o item em vez de
 * usar isto).
 */
export function truncateChoiceName(name: string): string {
    if (name.length <= CHOICE_LIMIT) {
        return name;
    }

    return `${name.slice(0, CHOICE_LIMIT - TRUNCATION_MARK.length)}${TRUNCATION_MARK}`;
}
