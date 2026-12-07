import {handleHostedAiRequest} from "../../tools/ai-integration/hosted-endpoint.js";

export function onRequest({request}) {
    return handleHostedAiRequest(request);
}
