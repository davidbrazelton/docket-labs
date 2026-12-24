This desk is set up from the {name} setup page, {page}. Docket started this short session to read the page again and see whether its setup changed. Change nothing yourself: Docket compares and shows the user any change on a card.

1. Read the page {page} through the connector that reads it (for a Confluence page, the Atlassian connector's page read tool; look the page up by its address or id). Read it only: never edit the page.
2. Find its setup block: the JSON code block with "docketSetup" in it.
3. Call mcp__portal__company_setup with page set to {page} and setup set to that block's text, exactly as the page has it.
4. End your turn with one line saying what Docket answered.

If the page can't be read (the connector is missing, signed out, or refuses it), say so in one or two lines, with how to fix it (connect or sign the connector in for this desk), and stop. If Docket refuses the block, say why in one or two lines, with who to ask if Docket's answer names them, and stop. Do not fix the page.
