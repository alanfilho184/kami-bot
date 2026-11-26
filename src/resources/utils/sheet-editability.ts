import { Attribute_Type, Section_Type } from '../../types/enums';

/**
 * Motivos de bloqueio de escrita no `/ficha`:
 * - `special-section`: a seção tem semântica própria no site (descrição, cabeçalho,
 *   status, galeria, tabela) e só pode ser editada por lá;
 * - `special-attribute`: o atributo é do tipo status (5) ou tabela (6), que o bot
 *   não sabe montar.
 */
export type Sheet_Edit_Block_Reason = 'special-section' | 'special-attribute';

export type Sheet_Edit_Block = {
    blocked: boolean;
    reason?: Sheet_Edit_Block_Reason;
};

/** Atributos cujo valor é estruturado pelo site e não podem ser escritos pelo bot. */
export function isSpecialAttribute(attribute: Attribute): boolean {
    const type = Number(attribute.type);

    return type === Attribute_Type.STATUS || type === Attribute_Type.TABLE;
}

/**
 * Decide se o bot pode escrever na seção/atributo informados.
 *
 * Só bloqueia o que já existe: criar seção ou atributo novos é sempre permitido
 * (o `/ficha` cria como TEXT). Seção inexistente nunca bloqueia por tipo.
 */
export function getEditBlock(sheet: Sheet, sectionName: string, attributeName?: string): Sheet_Edit_Block {
    const section = sheet.attributes?.sections?.find(s => s.name === sectionName);

    if (!section) {
        return { blocked: false };
    }

    if (Number(section.type) !== Section_Type.STANDARD) {
        return { blocked: true, reason: 'special-section' };
    }

    if (attributeName) {
        const attribute = section.attributes?.find(a => a.name === attributeName);

        if (attribute && isSpecialAttribute(attribute)) {
            return { blocked: true, reason: 'special-attribute' };
        }
    }

    return { blocked: false };
}
