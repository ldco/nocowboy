public class UserRepository
{
    private readonly AppDbContext _context;

    public void Load(IEnumerable<int> ids)
    {
        var users = _context.Users.Where(u => ids.Contains(u.Id)).ToList();
        foreach (var user in users)
        {
            System.Console.WriteLine(user.Id);
        }
    }
}
