CREATE TABLE users (
  id INTEGER PRIMARY KEY
);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id)
);

CREATE INDEX idx_orders_user_id ON orders (user_id);
