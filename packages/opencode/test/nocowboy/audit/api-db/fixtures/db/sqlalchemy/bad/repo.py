from sqlalchemy import text


def load(session, ids):
    for item in ids:
        row = session.query(User).filter(User.id == item).first()
        print(row)


def raw(session, value):
    return session.execute(f"SELECT * FROM users WHERE id = {value}")


def touch(session, users):
    for user in users:
        session.add(user)
        session.add(None)
