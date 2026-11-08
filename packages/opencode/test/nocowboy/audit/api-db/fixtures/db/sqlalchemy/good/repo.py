def load(session, ids):
    return session.query(User).filter(User.id.in_(ids)).all()


def save(session, user):
    with session.begin():
        session.add(user)
