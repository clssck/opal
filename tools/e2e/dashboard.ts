// Identical Markdown must work without rewriting fences when changing hosts.
export const dashboard = `# Survey

\`\`\`toc
\`\`\`

## Follow up

\`\`\`opal-tasks
not done
description includes Collect samples
\`\`\`

\`\`\`opal-dataview
TASK WHERE contains(text, "Collect samples")
\`\`\`

- [ ] Collect samples

\`\`\`opal-mermaid
flowchart LR
A[Collect] --> B[Analyze]
\`\`\`

End of survey`
