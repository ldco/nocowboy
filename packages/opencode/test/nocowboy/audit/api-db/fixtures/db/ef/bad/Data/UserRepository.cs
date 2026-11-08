public class UserRepository
{
    private readonly AppDbContext _context;

    public void Load(IEnumerable<int> ids)
    {
        foreach (var id in ids)
        {
            var user = _context.Users.Where(u => u.Id == id).FirstOrDefault();
            var raw = _context.Users.FromSqlRaw($"SELECT * FROM Users WHERE Id = {id}").ToList();
            _context.Users.Add(user);
            _context.Users.Add(user);
        }
    }
}
