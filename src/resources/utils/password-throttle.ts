/**
 * Throttle in-memory de tentativas de senha por chave (usuário + ficha).
 *
 * Janela deslizante de 60s com no máximo 5 tentativas: da 6ª em diante a
 * tentativa é recusada sem consultar a senha. O estado é por processo; reiniciar
 * o bot zera a contagem.
 */
export const PASSWORD_ATTEMPT_WINDOW_MS = 60_000;
export const PASSWORD_ATTEMPT_LIMIT = 5;

const attempts = new Map<string, number[]>();

/** Descarta timestamps fora da janela e remove a chave quando ficar vazia. */
function prune(key: string, now: number): number[] {
    const cutoff = now - PASSWORD_ATTEMPT_WINDOW_MS;
    const recent = (attempts.get(key) ?? []).filter(timestamp => timestamp > cutoff);

    if (recent.length === 0) {
        attempts.delete(key);
    } else {
        attempts.set(key, recent);
    }

    return recent;
}

/**
 * Registra uma tentativa com senha. Retorna `false` quando o limite da janela
 * já foi atingido (a tentativa recusada não é registrada).
 */
export function allowPasswordAttempt(key: string, now: number = Date.now()): boolean {
    const recent = prune(key, now);

    if (recent.length >= PASSWORD_ATTEMPT_LIMIT) {
        return false;
    }

    recent.push(now);
    attempts.set(key, recent);

    return true;
}

/** Zera as tentativas da chave (usado depois de uma senha correta). */
export function clearPasswordAttempts(key: string): void {
    attempts.delete(key);
}

/** Limpa todo o estado (testes). */
export function resetPasswordAttempts(): void {
    attempts.clear();
}
