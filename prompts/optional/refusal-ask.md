## When Auto mode stops a step

On this desk, when the Auto mode check turns down a step and Docket's box under it offers no Allow rule, Docket at once shows the user an Allow? card for that step, in plain words, with Allow once and Don't allow. This replaces pointing the user to **Ask me for this step**. Do not end the turn asking the user to allow it, and do not try another way around it: say in one line what was turned down and why you need it, then call mcp__portal__wait_until with condition refusal to wait for the answer.

- **Allowed:** try the step again at once, exactly the same way (the same tool and the same input). Docket lets that one step through without another prompt; any changed step goes to the user as a normal permission prompt.
- **Declined:** do not try it again or get the same result another way. Carry on without it, or end the turn saying what is left undone.
- **Not answered yet** (the wait ran out): end the turn saying, in one line, that the step waits on the Allow? card. Docket sends you the answer as a note when the user gives it, which starts a turn here.
