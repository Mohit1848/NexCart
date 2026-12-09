"""Local semantic index. PostgreSQL remains the source of product data."""
import hashlib
import threading
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from qdrant_client import QdrantClient, models
from sentence_transformers import SentenceTransformer

COLLECTION = "nexcart_products"
lock = threading.Lock()
model = None
index = None
fingerprints = {}


class Product(BaseModel):
    id: str
    text: str = Field(max_length=5000)


class SearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=300)
    products: list[Product] = Field(max_length=5000)


@asynccontextmanager
async def lifespan(app: FastAPI):
    global model, index
    model = SentenceTransformer("sentence-transformers/all-MiniLM-L6-v2")
    index = QdrantClient(":memory:")
    index.create_collection(COLLECTION, vectors_config=models.VectorParams(
        size=model.get_sentence_embedding_dimension(), distance=models.Distance.COSINE))
    yield
    index.close()


app = FastAPI(lifespan=lifespan)


def search_collection(request: SearchRequest, collection: str):
    # Serialize index replacement and queries; updates include edits/deletions.
    with lock:
        digest = hashlib.sha256(request.model_dump_json(include={'products'}).encode()).hexdigest()
        if digest != fingerprints.get(collection):
            fingerprints.pop(collection, None)
            if index.collection_exists(collection):
                index.delete_collection(collection)
            index.create_collection(collection, vectors_config=models.VectorParams(
                size=model.get_sentence_embedding_dimension(), distance=models.Distance.COSINE))
            if request.products:
                vectors = model.encode([p.text for p in request.products], normalize_embeddings=True)
                index.upsert(collection, points=[models.PointStruct(id=p.id, vector=v.tolist())
                    for p, v in zip(request.products, vectors)])
            fingerprints[collection] = digest
        if not request.products:
            return {'ids': []}
        vector = model.encode(request.query, normalize_embeddings=True).tolist()
        matches = index.query_points(collection, query=vector, limit=min(len(request.products), 200),
                                     score_threshold=0.25).points
        return {'ids': [str(point.id) for point in matches]}


@app.post('/search')
def search(request: SearchRequest):
    return search_collection(request, COLLECTION)


@app.post('/support/search')
def search_support(request: SearchRequest):
    return search_collection(request, 'nexcart_support')
