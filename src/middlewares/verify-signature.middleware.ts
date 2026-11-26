import { Request, Response, NextFunction } from 'express';
import config from '../configs/config';
import nacl from 'tweetnacl';
import { timingSafeEqual } from 'crypto';

/** Tolerância do timestamp da interação (mesma janela recomendada pelo Discord). */
export const SIGNATURE_MAX_AGE_SECONDS = 300;

function tokenMatches(provided: string | undefined, expected: string | undefined): boolean {
    if (!provided || !expected) {
        return false;
    }

    const providedBuffer = Buffer.from(provided);
    const expectedBuffer = Buffer.from(expected);

    return providedBuffer.length === expectedBuffer.length && timingSafeEqual(providedBuffer, expectedBuffer);
}

export default function verifySignature(req: Request, res: Response, next: NextFunction) {
    if (`${req.method}|${req.baseUrl}${req.path}` == 'POST|/interactions') {
        const signature = req.get('x-signature-ed25519')!;
        const timestamp = req.get('x-signature-timestamp')!;

        // Assinatura válida de uma interação antiga continua válida para
        // sempre; a janela de tempo impede replay de um payload capturado.
        const timestampSeconds = Number(timestamp);

        if (!Number.isFinite(timestampSeconds) || Math.abs(Date.now() / 1000 - timestampSeconds) > SIGNATURE_MAX_AGE_SECONDS) {
            return res.status(401).send({ error: 'Bad request signature' });
        }

        let isVerified = false;
        try {
            isVerified = nacl.sign.detached.verify(
                Buffer.from(timestamp + req.rawBody),
                Buffer.from(signature, 'hex'),
                Buffer.from(config.PUBLIC_KEY, 'hex')
            );
        } catch (err) {
            return res.status(401).send({ error: 'Bad request signature' });
        }

        if (!isVerified) {
            return res.status(401).send({ error: 'Bad request signature' });
        } else {
            next();
        }
    } else {
        if (tokenMatches(req.headers.authorization, config.API_TOKEN)) {
            next();
        } else {
            res.status(403).send({ error: 'Rota não disponível para o público' });
        }
    }
}
