import db from '../configs/database';
import SheetController from '../controllers/sheet.controller';
import { hashPassword, verifyPassword } from '../resources/utils/crypto';
import { randomBytes, timingSafeEqual } from 'crypto';
import { Sheet_Name } from '../types/validations';
import { Attribute_Type, Section_Type } from '../types/enums';

class SheetServices {
    //public static textRegex: RegExp = /^[a-zA-ZáàâãéèêíïóôõöúçñÁÀÂÃÉÈÍÏÓÔÕÖÚÇÑ+#@$%&*{}()/.,;:?!'"-_| ]{1,}(?: [a-zA-ZáàâãéèêíïóôõöúçñÁÀÂÃÉÈÍÏÓÔÕÖÚÇÑ+#@$%&*{}()/.,;:?!'"-_| ]+){0,}$/gim;
    // Sem a flag `g`: estes regex são usados com `.test()` várias vezes e o
    // `lastIndex` persistente fazia validações alternarem entre true/false.
    public static textRegex: RegExp =
        /([a-zA-Z0-9]+\(([a-zA-Z0-9\s<>.,;:?!@#$%¨&*()_+-={}\[\]\\|/?°ºª``^~]+\)))|((if|IF|or|OR|xor|XOR)(((\s+\(("|')([a-zA-Z0-9\s<>.,;:?!@#$%¨&*()_+-={}\[\]\\|/?°ºª``^~]+))("|')\))|(\s("|')([a-zA-Z0-9]+)("|'))))|(select|SELECT|insert|INSERT|update|UPDATE|delete|DELETE)|((\s+\*+\s)|(.+)|(\s+[a-zA-Z0-9]+))(from|FROM|into|INTO)((\s+[a-zA-Z0-9]\w+))|\s+(where|WHERE)/im;
    public static numberRegex: RegExp = /^-?\d+(?:\.\d+)?$/;
    public static positiveNumberRegex: RegExp = /^([0-9]+)$/im;
    public static imageRegex: RegExp = /https?:\/\/.*\.(?:png|jpg|jpeg|gif|svg|webp)/i;

    static prepareNewSheet(name: string, userId: number): Prepared_Sheet {
        const newSheet: Prepared_Sheet = {
            sheet_name: name,
            user_id: userId,
            // 4 bytes em hex = 8 caracteres alfanuméricos, sem o gerador
            // previsível de Math.random.
            sheet_password: randomBytes(4).toString('hex'),
            attributes: { sections: new Array() },
            is_public: false,
            legacy: false,
            last_use: new Date()
        };

        return newSheet;
    }

    static readonly LEGACY_SECTION_SIZE = 25;

    static convertLegacySheet(sheet: Sheet): Sheet {
        if (sheet.legacy != true) {
            return sheet;
        }

        const raw = sheet.attributes as unknown as Record<string, unknown> | null | undefined;

        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            sheet.attributes = { sections: [] } as unknown as Sheet['attributes'];
            sheet.legacy = false;
            return sheet;
        }

        if ('sections' in raw && Array.isArray((raw as { sections?: unknown }).sections)) {
            sheet.legacy = false;
            return sheet;
        }

        const keys = Object.keys(raw);
        const sectionCount = Math.ceil(keys.length / SheetServices.LEGACY_SECTION_SIZE);
        const sections: Array<{
            name: string;
            position: number;
            type: number;
            attributes: Array<{ name: string; value: string | number; type: Attribute_Type; position: number }>;
        }> = [];

        let absolutePosition = 0;
        for (let s = 0; s < sectionCount; s++) {
            const sectionAttributes = keys
                .slice(
                    s * SheetServices.LEGACY_SECTION_SIZE,
                    s * SheetServices.LEGACY_SECTION_SIZE + SheetServices.LEGACY_SECTION_SIZE
                )
                .map(key => ({
                    name: key,
                    value: (raw as Record<string, unknown>)[key] as unknown as string | number,
                    type: isNaN(Number((raw as Record<string, unknown>)[key]))
                        ? Attribute_Type.TEXT
                        : Attribute_Type.NUMBER,
                    position: absolutePosition++
                }));

            sections.push({
                name: `Info ${s + 1}`,
                position: s,
                type: 0,
                attributes: sectionAttributes
            });
        }

        sheet.attributes = { sections } as unknown as Sheet['attributes'];
        sheet.legacy = false;
        return sheet;
    }

    static async validateModification(
        sheet: Sheet,
        attribute_type: Attribute_Type,
        section: string,
        attribute: string,
        value: string
    ): Promise<Array<{ field: string; code: string }> | Sheet> {
        const errors: Array<{ field: string; code: string }> = [];

        SheetServices.convertLegacySheet(sheet);

        if (attribute_type == Attribute_Type.TEXT) {
            section = `${section}`;
            attribute = `${attribute}`;
            value = `${value}`;

            if (attribute.length < 1 || attribute.length > 256) {
                errors.push({ field: 'attribute', code: 'name-size' });
            }

            if (this.textRegex.test(attribute)) {
                errors.push({ field: 'attribute', code: 'name-invalid' });
            }

            if (value.length < 1 || value.length > 1024) {
                errors.push({ field: 'value', code: 'value-size' });
            }

            if (this.textRegex.test(value)) {
                errors.push({ field: 'value', code: 'value-invalid' });
            }

            if (section.length < 1 || section.length > 256) {
                errors.push({ field: 'section', code: 'section-size' });
            }

            if (this.textRegex.test(section)) {
                errors.push({ field: 'section', code: 'section-invalid' });
            }

        } else if (attribute_type == Attribute_Type.NUMBER) {
            section = `${section}`;
            attribute = `${attribute}`;
            // Aceita "10", "-3", "1.5" e "1,5" (vírgula decimal vira ponto); o
            // valor continua sendo salvo como string pelo site.
            value = `${value}`.trim().replace(',', '.');

            if (attribute.length < 1 || attribute.length > 256) {
                errors.push({ field: 'attribute', code: 'name-size' });
            }

            if (this.textRegex.test(attribute)) {
                errors.push({ field: 'attribute', code: 'name-invalid' });
            }

            if (value.length < 1 || value.length > 1024) {
                errors.push({ field: 'value', code: 'value-size' });
            } else if (!this.numberRegex.test(value)) {
                errors.push({ field: 'value', code: 'value-invalid' });
            }

            if (section.length < 1 || section.length > 256) {
                errors.push({ field: 'section', code: 'section-size' });
            }

            if (this.textRegex.test(section)) {
                errors.push({ field: 'section', code: 'section-invalid' });
            }

        } else if (attribute_type == Attribute_Type.IMAGE) {
            section = `${section}`;
            attribute = `${attribute}`;
            value = `${value}`;

            if (attribute.length < 1 || attribute.length > 256) {
                errors.push({ field: 'attribute', code: 'name-size' });
            }

            if (this.textRegex.test(attribute)) {
                errors.push({ field: 'attribute', code: 'name-invalid' });
            }

            if (value.length < 1 || value.length > 1024) {
                errors.push({ field: 'value', code: 'value-size' });
            }

            //TODO: Possivelmente mudar pra regex de url para não precisar do http/https
            if (!this.imageRegex.test(value)) {
                errors.push({ field: 'value', code: 'value-invalid' });
            }

            if (section.length < 1 || section.length > 256) {
                errors.push({ field: 'section', code: 'section-size' });
            }

            if (this.textRegex.test(section)) {
                errors.push({ field: 'section', code: 'section-invalid' });
            }

        } else if (attribute_type == Attribute_Type.LIST) {
            section = `${section}`;
            attribute = `${attribute}`;
            const rawValue = `${value}`;

            // Formatos aceitos:
            // add: 2 | Poção
            // del: Poção
            // mod item 1: 2 | Elixir
            const addMatch = /^add\s*:\s*(\d+)\s*\|\s*(.+)$/i.exec(rawValue.trim());
            const delMatch = /^del\s*:\s*(.+)$/i.exec(rawValue.trim());
            const modMatch = /^mod\s+item\s+(\d+)\s*:\s*(\d+)\s*\|\s*(.+)$/i.exec(rawValue.trim());

            let listItem: {
                action: 'add' | 'del' | 'mod' | 'invalid';
                quantity: string;
                value: string;
                item: number;
            } = {
                action: 'invalid',
                quantity: '',
                value: '',
                item: -1
            };

            if (addMatch) {
                listItem = { action: 'add', quantity: addMatch[1], value: addMatch[2].trim(), item: -1 };
            } else if (delMatch) {
                listItem = { action: 'del', quantity: '', value: delMatch[1].trim(), item: -1 };
            } else if (modMatch) {
                listItem = {
                    action: 'mod',
                    quantity: modMatch[2],
                    value: modMatch[3].trim(),
                    item: parseInt(modMatch[1], 10)
                };
            }

            const existingSection = sheet.attributes.sections.find(s => s.name === section);
            const existingAttribute = existingSection?.attributes.find(a => a.name === attribute);

            if (attribute.length < 1 || attribute.length > 256) {
                errors.push({ field: 'attribute', code: 'name-size' });
            }

            if (this.textRegex.test(attribute)) {
                errors.push({ field: 'attribute', code: 'name-invalid' });
            }

            if (rawValue.length < 1 || rawValue.length > 1024) {
                errors.push({ field: 'value', code: 'value-size' });
            }

            if (listItem.action === 'invalid') {
                errors.push({ field: 'value', code: 'value-invalid' });
            }

            if (listItem.action === 'mod' && listItem.item < 1) {
                errors.push({ field: 'value', code: 'value-invalid' });
            }

            if (this.textRegex.test(listItem.value)) {
                errors.push({ field: 'value', code: 'value-invalid' });
            }

            if (listItem.quantity.length > 32) {
                errors.push({ field: 'value', code: 'quantity-size' });
            }

            if (section.length < 1 || section.length > 256) {
                errors.push({ field: 'section', code: 'section-size' });
            }

            if (this.textRegex.test(section)) {
                errors.push({ field: 'section', code: 'section-invalid' });
            }


            // O comando infere o tipo do atributo existente, então operações de
            // lista nunca trocam o tipo nem convertem um atributo de outro tipo.
            if (existingAttribute && Number(existingAttribute.type) !== Attribute_Type.LIST) {
                errors.push({ field: 'attribute', code: 'type-mismatch' });
            }

            if (errors.length === 0) {
                let list: Array<{ name: string; quantity: string | number }> = [];

                if (existingAttribute && Number(existingAttribute.type) === Attribute_Type.LIST) {
                    const current = (
                        existingAttribute.value as unknown as {
                            items?: Array<{ name: string; quantity: string | number }>;
                        } | null
                    )?.items;

                    if (Array.isArray(current)) {
                        list = current;
                    }
                }

                if (listItem.action === 'add') {
                    list.push({ name: listItem.value, quantity: listItem.quantity });
                } else if (listItem.action === 'del') {
                    list = list.filter(item => `${item.name}`.trim() !== listItem.value);
                } else if (listItem.action === 'mod') {
                    list = list.map((item, index) =>
                        index + 1 === listItem.item ? { ...item, name: listItem.value, quantity: listItem.quantity } : item
                    );
                }

                value = { items: list } as unknown as string;
            }
        } else if (attribute_type == Attribute_Type.BAR) {
            section = `${section}`;
            attribute = `${attribute}`;
            const rawValue = `${value}`;

            const trimmedValue = rawValue.trim();
            const modifierPattern = /^\d+(?:[.,]\d+)?$/;
            const toBarNumber = (text: string) => Number(text.replace(',', '.'));

            // +N / -N aumentam ou diminuem o atual; N/M (ou N,M/N,M) define
            // valor atual e máximo. Qualquer outro formato gera value-invalid
            // em vez de NaN.
            let barItem: { action: 'add' | 'sub' | 'mod'; amount: number; actual: number; max: number } = {
                action: 'mod',
                amount: 0,
                actual: NaN,
                max: NaN
            };

            if (trimmedValue[0] === '+' || trimmedValue[0] === '-') {
                const modifier = trimmedValue.slice(1).trim();

                if (modifierPattern.test(modifier)) {
                    barItem = {
                        action: trimmedValue[0] === '+' ? 'add' : 'sub',
                        amount: toBarNumber(modifier),
                        actual: NaN,
                        max: NaN
                    };
                }
            } else {
                const barMatch = /^(\d+(?:[.,]\d+)?)\s*\/\s*(\d+(?:[.,]\d+)?)$/.exec(trimmedValue);

                if (barMatch) {
                    barItem = {
                        action: 'mod',
                        amount: 0,
                        actual: toBarNumber(barMatch[1]),
                        max: toBarNumber(barMatch[2])
                    };
                }
            }

            if (attribute.length < 1 || attribute.length > 256) {
                errors.push({ field: 'attribute', code: 'name-size' });
            }

            if (this.textRegex.test(attribute)) {
                errors.push({ field: 'attribute', code: 'name-invalid' });
            }

            if (rawValue.length < 1 || rawValue.length > 1024) {
                errors.push({ field: 'value', code: 'value-size' });
            }

            if (this.textRegex.test(rawValue)) {
                errors.push({ field: 'value', code: 'value-invalid' });
            }

            if (barItem.action === 'mod' && (!Number.isFinite(barItem.actual) || !Number.isFinite(barItem.max))) {
                errors.push({ field: 'value', code: 'value-invalid' });
            }

            if (section.length < 1 || section.length > 256) {
                errors.push({ field: 'section', code: 'section-size' });
            }

            if (this.textRegex.test(section)) {
                errors.push({ field: 'section', code: 'section-invalid' });
            }


            if (errors.length === 0) {
                const sheet_section = sheet.attributes.sections.find(s => s.name === section);

                if (sheet_section) {
                    const sheet_attribute = sheet_section.attributes.find(a => a.name === attribute);

                    if (!sheet_attribute) {
                        errors.push({ field: 'attribute', code: 'attribute-not-found' });
                    } else if (Number(sheet_attribute.type) !== Attribute_Type.BAR) {
                        errors.push({ field: 'attribute', code: 'type-mismatch' });
                    } else if (barItem.action === 'add' || barItem.action === 'sub') {
                        const bar = sheet_attribute.value as unknown as {
                            actual: number;
                            max: number;
                            min: number;
                            step: number;
                        } | null;

                        const actual = bar ? Number(bar.actual) : NaN;

                        if (!bar || !Number.isFinite(actual)) {
                            errors.push(
                                barItem.action === 'sub'
                                    ? { field: 'attribute', code: 'attribute-not-found' }
                                    : { field: 'attribute', code: 'type-mismatch' }
                            );
                        } else {
                            const nextActual =
                                barItem.action === 'add' ? actual + barItem.amount : actual - barItem.amount;

                            if (!Number.isFinite(nextActual)) {
                                errors.push({ field: 'value', code: 'value-invalid' });
                            } else {
                                bar.actual = nextActual;
                                value = bar as unknown as string;
                            }
                        }
                    } else {
                        const rawBar: unknown = sheet_attribute.value;
                        const bar =
                            rawBar && typeof rawBar === 'object' && !Array.isArray(rawBar)
                                ? (rawBar as {
                                      actual: number;
                                      max: number;
                                      min: number;
                                      step: number;
                                  })
                                : null;
                        const isBarNumber = (candidate: unknown) =>
                            (typeof candidate === 'number' || typeof candidate === 'string') &&
                            `${candidate}`.trim() !== '' &&
                            Number.isFinite(Number(candidate));

                        // Só muta quando o valor atual é um objeto de barra válido: primitivo
                        // legado vira type-mismatch em vez de throw ao atribuir propriedade.
                        if (bar && isBarNumber(bar.actual) && isBarNumber(bar.max)) {
                            bar.actual = barItem.actual;
                            bar.max = barItem.max;
                            value = bar as unknown as string;
                        } else if (rawBar === null || rawBar === undefined) {
                            const newBar = {
                                actual: barItem.actual,
                                max: barItem.max,
                                min: 0,
                                step: 1
                            };

                            value = newBar as unknown as string;
                        } else {
                            errors.push({ field: 'attribute', code: 'type-mismatch' });
                        }
                    }
                }
            }
        } else {
            errors.push({ field: 'attribute_type', code: 'invalid' });
        }

        if (errors.length === 0) {
            // A seção é localizada pelo nome, nunca por `position`: a posição é
            // um campo da ficha (pode divergir do índice real do array) e usá-la
            // como índice sobrescrevia outra seção e corrompia a ficha.
            const section_index = sheet.attributes.sections.findIndex(s => s.name === section);

            let sheet_section: Sheet_Section;

            if (section_index === -1) {
                // Seção nova (criada pelo /ficha): entra no fim da ficha.
                sheet_section = { name: section, position: sheet.attributes.sections.length, attributes: [], type: 0 };
            } else {
                sheet_section = sheet.attributes.sections[section_index];
            }

            let sheet_attribute = sheet_section.attributes.find(a => a.name === attribute);

            if (!sheet_attribute) {
                // Criar sempre acrescenta no fim; editar mantém o índice atual.
                sheet_attribute = {
                    name: attribute,
                    value: value,
                    position: sheet_section.attributes.length,
                    type: attribute_type
                };
            } else {
                sheet_attribute.value = value;

                // O tipo é imutável pelo bot: a mudança de tipo só acontece no site.
                // `attribute_type` aqui já é o tipo atual do atributo.
            }

            let attribute_index = sheet_section.attributes.findIndex(a => a.name === attribute);

            if (attribute_index === -1) {
                sheet_section.attributes.push(sheet_attribute);
            } else {
                sheet_section.attributes[attribute_index] = sheet_attribute;
            }

            if (section_index === -1) {
                sheet.attributes.sections.push(sheet_section);
            } else {
                sheet.attributes.sections[section_index] = sheet_section;
            }

            sheet.last_use = new Date();

            return sheet;
        } else {
            return errors;
        }
    }

    static async hashPasswordValue(password: string): Promise<string> {
        return await hashPassword(password);
    }

    static async verifySheetPassword(sheet: Sheet, password: string): Promise<boolean> {
        try {
            if (!password) return false;

            const stored = (sheet as any).sheet_password;

            // bcrypt hashes usually start with $2a$ or $2b$ or $2y$
            const bcryptRegex = /^\$2[aby]\$/;

            if (typeof stored === 'string' && bcryptRegex.test(stored)) {
                return await verifyPassword(stored, password);
            }

            // fallback to plaintext comparison for non-hashed entries
            const expected = Buffer.from(`${stored ?? ''}`);
            const provided = Buffer.from(`${password}`);

            if (expected.length !== provided.length) {
                return false;
            }

            return timingSafeEqual(expected, provided);
        } catch (err) {
            return false;
        }
    }

    static async validateDeleteAttribute(
        sheet: Sheet,
        section: string,
        attribute: string
    ): Promise<Array<{ field: string; code: string }> | Sheet> {
        const errors: Array<{ field: string; code: string }> = [];

        SheetServices.convertLegacySheet(sheet);

        section = `${section}`;
        attribute = `${attribute}`;

        const sectionIndex = sheet.attributes.sections.findIndex(s => s.name === section);

        if (sectionIndex === -1) {
            errors.push({ field: 'section', code: 'section-not-found' });
            return errors;
        }

        const sheet_section = sheet.attributes.sections[sectionIndex];
        const attributeIndex = sheet_section.attributes.findIndex(a => a.name === attribute);

        if (attributeIndex === -1) {
            errors.push({ field: 'attribute', code: 'attribute-not-found' });
            return errors;
        }

        sheet_section.attributes.splice(attributeIndex, 1);

        sheet_section.attributes.forEach((a, idx) => {
            a.position = idx;
        });

        sheet.attributes.sections[sectionIndex] = sheet_section;
        sheet.last_use = new Date();

        return sheet;
    }

    static async validateDeleteSection(
        sheet: Sheet,
        section: string
    ): Promise<Array<{ field: string; code: string }> | Sheet> {
        const errors: Array<{ field: string; code: string }> = [];

        SheetServices.convertLegacySheet(sheet);

        section = `${section}`;

        const sectionIndex = sheet.attributes.sections.findIndex(s => s.name === section);

        if (sectionIndex === -1) {
            errors.push({ field: 'section', code: 'section-not-found' });
            return errors;
        }

        sheet.attributes.sections.splice(sectionIndex, 1);

        sheet.attributes.sections.forEach((s, idx) => {
            s.position = idx;
            if (Array.isArray(s.attributes)) {
                s.attributes.forEach((a, j) => {
                    a.position = j;
                });
            }
        });

        sheet.last_use = new Date();

        return sheet;
    }

    /**
     * Move um atributo existente na própria seção (intra) ou para outra seção
     * (inter), preservando nome, tipo e valor.
     *
     * A posição é 1-based na entrada: "1" é o primeiro item. Aceita apenas
     * dígitos após trim — vazio, sinal ("+1"/"-1"), decimal, notação
     * científica e "0" retornam `position-invalid`.
     * - Intra: válida de 1 até n (n = total de atributos da seção; n é o fim).
     * - Inter: válida de 1 até m+1 no destino existente (m+1 é o fim); se o
     *   destino não existir, ele é criado vazio (type 0) no fim da ficha e a
     *   única posição válida é 1. Nomes duplicados no destino são recusados.
     *
     * Internamente a posição continua 0-based: a conversão (`position - 1`)
     * acontece uma única vez, aqui.
     *
     * Mover para a própria posição é sucesso sem mudança: a ficha e o
     * `last_use` não são alterados, porque nada mudou de fato.
     */
    static async validateMoveAttribute(
        sheet: Sheet,
        section: string,
        attribute: string,
        new_position: string | number,
        new_section?: string
    ): Promise<Array<{ field: string; code: string }> | Sheet> {
        SheetServices.convertLegacySheet(sheet);

        section = `${section}`;
        attribute = `${attribute}`;

        const originIndex = sheet.attributes.sections.findIndex(s => s.name === section);

        if (originIndex === -1) {
            return [{ field: 'section', code: 'section-not-found' }];
        }

        const originSection = sheet.attributes.sections[originIndex];
        const attributeIndex = originSection.attributes.findIndex(a => a.name === attribute);

        if (attributeIndex === -1) {
            return [{ field: 'attribute', code: 'attribute-not-found' }];
        }

        const rawPosition = `${new_position ?? ''}`.trim();

        // A lista é 1-based e a posição é sempre inteira: só dígitos, sem
        // sinal, decimal ou notação científica.
        if (!/^\d+$/.test(rawPosition)) {
            return [{ field: 'position', code: 'position-invalid' }];
        }

        const position = Number(rawPosition);

        if (position < 1) {
            return [{ field: 'position', code: 'position-invalid' }];
        }

        const destName = `${new_section ?? ''}`.trim();

        if (!destName || destName === section) {
            // Intra: valores visíveis vão de 1 até n, e n é o fim.
            if (position > originSection.attributes.length) {
                return [{ field: 'position', code: 'position-invalid' }];
            }

            const targetIndex = position - 1;

            if (targetIndex === attributeIndex) {
                // Sucesso sem mudança; ver comentário do método.
                return sheet;
            }

            const [moved] = originSection.attributes.splice(attributeIndex, 1);
            const insertIndex = Math.min(targetIndex, originSection.attributes.length);

            originSection.attributes.splice(insertIndex, 0, moved);
            originSection.attributes.forEach((a, idx) => {
                a.position = idx;
            });

            sheet.attributes.sections[originIndex] = originSection;
            sheet.last_use = new Date();

            return sheet;
        }

        const destIndex = sheet.attributes.sections.findIndex(s => s.name === destName);
        const destSection = destIndex === -1 ? undefined : sheet.attributes.sections[destIndex];

        if (destSection?.attributes.some(a => a.name === attribute)) {
            return [{ field: 'attribute', code: 'name-duplicate' }];
        }

        if (!destSection) {
            if (destName.length < 1 || destName.length > 256) {
                return [{ field: 'section', code: 'section-size' }];
            }

            if (this.textRegex.test(destName)) {
                return [{ field: 'section', code: 'section-invalid' }];
            }
        }

        // Inter: 1 até m+1 (m+1 é o fim; m = 0 quando a seção será criada).
        const destCount = destSection ? destSection.attributes.length : 0;

        if (position > destCount + 1) {
            return [{ field: 'position', code: 'position-invalid' }];
        }

        const targetIndex = position - 1;

        const [moved] = originSection.attributes.splice(attributeIndex, 1);

        originSection.attributes.forEach((a, idx) => {
            a.position = idx;
        });

        sheet.attributes.sections[originIndex] = originSection;

        const targetSection: Sheet_Section =
            destSection ?? {
                name: destName,
                position: sheet.attributes.sections.length,
                type: Section_Type.STANDARD,
                attributes: []
            };

        if (destSection) {
            sheet.attributes.sections[destIndex] = targetSection;
        } else {
            sheet.attributes.sections.push(targetSection);
        }

        targetSection.attributes.splice(targetIndex, 0, moved);
        targetSection.attributes.forEach((a, idx) => {
            a.position = idx;
        });

        sheet.last_use = new Date();

        return sheet;
    }

    static async validateRenameAttribute(
        sheet: Sheet,
        section: string,
        oldName: string,
        newName: string
    ): Promise<Array<{ field: string; code: string }> | Sheet> {
        const errors: Array<{ field: string; code: string }> = [];

        SheetServices.convertLegacySheet(sheet);

        section = `${section}`;
        oldName = `${oldName}`;
        newName = `${newName}`;

        if (newName.length < 1 || newName.length > 256) {
            errors.push({ field: 'attribute', code: 'name-size' });
        }

        if (this.textRegex.test(newName)) {
            errors.push({ field: 'attribute', code: 'name-invalid' });
        }

        if (this.textRegex.test(section)) {
            errors.push({ field: 'section', code: 'section-invalid' });
        }

        if (errors.length > 0) {
            return errors;
        }

        const sectionIndex = sheet.attributes.sections.findIndex(s => s.name === section);

        if (sectionIndex === -1) {
            errors.push({ field: 'section', code: 'section-not-found' });
            return errors;
        }

        const sheet_section = sheet.attributes.sections[sectionIndex];
        const attributeIndex = sheet_section.attributes.findIndex(a => a.name === oldName);

        if (attributeIndex === -1) {
            errors.push({ field: 'attribute', code: 'attribute-not-found' });
            return errors;
        }

        const duplicate = sheet_section.attributes.find(a => a.name === newName);
        if (duplicate) {
            errors.push({ field: 'attribute', code: 'name-duplicate' });
            return errors;
        }

        sheet_section.attributes[attributeIndex].name = newName;
        sheet.attributes.sections[sectionIndex] = sheet_section;
        sheet.last_use = new Date();

        return sheet;
    }

    static async validateRenameSection(
        sheet: Sheet,
        oldName: string,
        newName: string
    ): Promise<Array<{ field: string; code: string }> | Sheet> {
        const errors: Array<{ field: string; code: string }> = [];

        SheetServices.convertLegacySheet(sheet);

        oldName = `${oldName}`;
        newName = `${newName}`;

        if (newName.length < 1 || newName.length > 256) {
            errors.push({ field: 'section', code: 'section-size' });
        }

        if (this.textRegex.test(newName)) {
            errors.push({ field: 'section', code: 'section-invalid' });
        }

        if (errors.length > 0) {
            return errors;
        }

        const sectionIndex = sheet.attributes.sections.findIndex(s => s.name === oldName);

        if (sectionIndex === -1) {
            errors.push({ field: 'section', code: 'section-not-found' });
            return errors;
        }

        const duplicate = sheet.attributes.sections.find(s => s.name === newName);
        if (duplicate) {
            errors.push({ field: 'section', code: 'name-duplicate' });
            return errors;
        }

        sheet.attributes.sections[sectionIndex].name = newName;
        sheet.last_use = new Date();

        return sheet;
    }
}

export default SheetServices;
