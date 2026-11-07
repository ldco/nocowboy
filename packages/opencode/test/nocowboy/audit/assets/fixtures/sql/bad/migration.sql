DROP TABLE users;

CREATE TABLE orders (
  id INTEGER,
  user_id INTEGER REFERENCES users(id)
);

DELETE FROM sessions;
