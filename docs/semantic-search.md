# Semantic product search

Smart search combines keyword matches with semantic matches from a local Sentence Transformers model and an in-memory Qdrant index. Product names, descriptions and categories are indexed; PostgreSQL supplies the displayed product details and enforces category, maximum-price and active-product filters. The index is rebuilt when catalog text changes. It is held in memory and is rebuilt after the service restarts.

## Run locally

Use Python 3.10 or later and Node 22. From `ai-service`:

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
.\.venv\Scripts\python -m uvicorn main:app --host 127.0.0.1 --port 8001
```

The first start downloads the `sentence-transformers/all-MiniLM-L6-v2` model. Keep this service bound to localhost or a private network: it has no authentication. Start the existing backend and client as described in the README. On the catalog page select **Smart search**, enter a query, and optionally set a maximum price. If the service is offline or slow, the API returns keyword results and the page says so. Set `SEMANTIC_SERVICE_URL` on the Express server if the service runs at a different private address.

The current implementation is intended for development and small catalogs: it indexes at most 5,000 active products, retrieves up to 200 semantic candidates and 50 exact keyword matches, and paginates within those candidates. For larger catalogs use a persistent, separately secured Qdrant service and incremental indexing. Search requests send catalog text to the configured service; configure only a trusted endpoint. Prices and stock in sample listings are illustrative.
