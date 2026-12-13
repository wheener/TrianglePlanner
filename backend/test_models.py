from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
import models

# In-memory test db
engine = create_engine("sqlite:///:memory:")
models.Base.metadata.create_all(bind=engine)
SessionLocal = sessionmaker(bind=engine)
db = SessionLocal()

print("Schema initialization successful!")
db.close()
