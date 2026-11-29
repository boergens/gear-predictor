// Everything under /api is handled by server/routes.js.
import { handle } from '../../server/routes.js';

export const onRequest = (context) => handle(context);
