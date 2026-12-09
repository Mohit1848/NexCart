# Support answers

Select **Support** in the assistant to ask questions about the store guide. The backend reads `docs/support/store-guide.md`, splits it into sections, and sends those sections to the local AI service for a separate Qdrant vector search. Retrieved excerpts appear under Sources in the chat. When OpenAI is configured it can summarize the excerpts; otherwise the assistant returns the excerpts directly. If retrieval is unavailable or no section matches, it says it cannot confirm.

Edit the guide only with verified store information. No approved returns, delivery, or refund policy has been provided; the guide deliberately says those terms are unknown. Existing promotional text in the storefront should not be treated as a verified policy. The support index is in memory and rebuilds when guide sections change or the AI service restarts. Run the AI service as described in `docs/semantic-search.md`. The AI service is unauthenticated and must remain on a trusted private interface.

Retrieved sources can be irrelevant and generated answers can still be inaccurate; review the cited excerpts. This feature does not access personal orders, handle returns, or perform account actions.
