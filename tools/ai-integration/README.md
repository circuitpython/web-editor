# AI feature prototype

## Hosted beta

Open [the beta editor](https://code-beta.circuitpython.org/), save your own
OpenAI, Claude, or Ollama Cloud API key in **Settings → AI provider keys**, then select **AI**
in the footer. The keys are saved in that browser's settings for the beta site.
The beta server forwards each AI request over HTTPS to its provider using your
key without saving the key. Use **Remove** in Settings to clear a saved key.

## Local development

Run `npm run dev:ai` from the web editor checkout and open
[http://localhost:5174/](http://localhost:5174/). The development server
listens on this computer's loopback interface.

Save an API key under **Settings → AI provider keys**. Open a Python file or
start a blank document, then select **AI** in the footer to open the panel.
Describe the edit. Select the current model to open the menu of available
models grouped by family. Select the current effort to change it when the
model supports multiple levels. The picker starts at **Low**
for GPT and at the model's default level for Claude. The editor remembers your
model and any effort you set. Changing effort to **Medium** or higher allows
up to 32,768 output tokens and two minutes for the request. Select the up arrow
or press **Enter** to apply.
Use **Shift+Enter** for a new line. The arrow becomes a **Stop** button while a
request is running.

Apply sends the prompt and current editor source to the selected provider and
updates the editor with the result. **Undo AI edit** appears above the code
after generation. Once you make another edit, use the editor's normal Undo
shortcut. Review the code and use **Save + Run** to write it to the board.
Generation works while disconnected.

The AI panel can also use the editor's commands. **Format this code** runs the same
Python formatter as the toolbar and adds one undo step for any change.
**Save the file as xyz.py** opens the standard Save As dialog with `xyz.py`
filled in. Choose the destination and confirm **Save** in the dialog. The
editor uses its usual overwrite check for existing files.

The editor checks model availability with each saved key when the AI panel
opens and after Settings closes. Claude reports which models support the
structured output the editor uses. For OpenAI, the editor checks availability
against models with documented Responses API and structured output support.
For Ollama Cloud, [create an Ollama API key](https://docs.ollama.com/cloud/api)
and enter it in the **Ollama Cloud API key** field. The editor lists cloud text
models and uses each model's default effort. The editor validates Ollama Cloud
replies before applying edits. [Ollama Cloud capabilities](https://docs.ollama.com/cloud)

These checks use the providers' model listing APIs. The local server saves keys
in a private file outside the checkout. On macOS the file is
`~/Library/Application Support/CircuitPython Web Editor/ai-integration-keys.json`.
On first access, the editor migrates `ask-ai-keys.json` in that directory
if `ai-integration-keys.json` is absent.
Use **Remove** in Settings to delete a credential. Use a project API key
from the linked API organization to use OpenAI credit grants.

For Wi-Fi board testing, start the server with `CIRCUITPY_BOARD_URL` set to the
board's HTTP origin and open
[the board connection page](http://localhost:5174/code/#backend=web&host=localhost:5174).
Chrome may prompt for the board's Web Workflow password.

Run `node --test tools/ai-integration/test/*.test.js` to check the endpoint and provider
adapters with synthetic credentials and mocked model responses.
