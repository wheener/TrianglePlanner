from sqlalchemy import Column, Integer, String, Float, DateTime, ForeignKey, Table, JSON
from sqlalchemy.orm import relationship, declarative_base
from datetime import datetime, timezone

Base = declarative_base()

# Task Dependencies Link Table
task_dependencies = Table(
    'task_dependencies',
    Base.metadata,
    Column('predecessor_id', Integer, ForeignKey('tasks.id'), primary_key=True),
    Column('successor_id', Integer, ForeignKey('tasks.id'), primary_key=True),
    Column('dependency_type', String, default='FS'), 
    Column('is_enforced', Integer, default=1) # Default to 1 (Enforced)
)

class Project(Base):
    __tablename__ = "projects"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String)
    source = Column(String, default="local") # "local", "jira", "asana"
    connection_config = Column(JSON, nullable=True) # Stores URL, mapping, etc.
    deadline = Column(DateTime)
    # Global Settings
    max_legal_daily_hours = Column(Float, default=10.0) 
    default_task_effort = Column(Float, default=20.0)
    default_task_duration_days = Column(Integer, default=10)
    tasks = relationship("Task", back_populates="project")

class Resource(Base):
    __tablename__ = "resources"
    id = Column(Integer, primary_key=True, index=True)
    project_id = Column(Integer, ForeignKey('projects.id'), nullable=True) # Linked to project
    name = Column(String) # "Person" name
    source = Column(String, default="local") # "local" or "jira"
    external_id = Column(String, nullable=True)
    skills = Column(JSON)
    hourly_rate = Column(Float)
    capacity_per_week = Column(Float, default=40.0)
    working_days_per_week = Column(Integer, default=5) # 1 to 7 days
    unproductivity_factor = Column(Float, default=0.05) # 5% default
    stress_threshold_min = Column(Float, default=0.9)
    stress_threshold_max = Column(Float, default=1.1)
    tasks = relationship("Task", back_populates="assignee")

class Task(Base):
    __tablename__ = "tasks"
    __table_args__ = {"sqlite_autoincrement": True}  # never reuse ids of deleted tasks
    id = Column(Integer, primary_key=True, index=True)
    project_id = Column(Integer, ForeignKey('projects.id'))
    parent_task_id = Column(Integer, ForeignKey('tasks.id'), nullable=True) 
    title = Column(String)
    effort_hours = Column(Float, default=0.0)
    start_date = Column(DateTime)
    end_date = Column(DateTime)
    assignee_id = Column(Integer, ForeignKey('resources.id'), nullable=True)
    status = Column(String, default="TODO")
    fixed_variable = Column(String, default="effort") 
    is_parent = Column(Integer, default=0)
    order = Column(Integer, default=0) # For manual reordering in Explorer
    is_expanded = Column(Integer, default=1) # UI state for parent items
    predecessor_id = Column(Integer, ForeignKey('tasks.id'), nullable=True) # Simple link
    
    # New fields for multi-platform support
    source = Column(String, default="local") 
    external_id = Column(String, nullable=True) 
    sync_enabled = Column(Integer, default=0) 
    
    project = relationship("Project", back_populates="tasks")
    assignee = relationship("Resource", back_populates="tasks")
    
    # Hierarchy relationships
    parent = relationship("Task", remote_side=[id], foreign_keys=[parent_task_id], back_populates="sub_tasks")
    sub_tasks = relationship("Task", back_populates="parent", foreign_keys=[parent_task_id])
    
    # Simple predecessor relationship
    predecessor = relationship("Task", remote_side=[id], foreign_keys=[predecessor_id])
    
    # Relationships for dependencies (Many-to-Many via table)
    successors = relationship(
        "Task",
        secondary=task_dependencies,
        primaryjoin=id==task_dependencies.c.predecessor_id,
        secondaryjoin=id==task_dependencies.c.successor_id,
        backref="predecessors_list"
    )

class AuditLog(Base):
    __tablename__ = "audit_logs"
    id = Column(Integer, primary_key=True, index=True)
    timestamp = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    user_id = Column(String)
    action = Column(String)
    details = Column(JSON)
