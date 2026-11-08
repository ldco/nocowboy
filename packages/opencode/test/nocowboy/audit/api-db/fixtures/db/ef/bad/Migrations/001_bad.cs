using Microsoft.EntityFrameworkCore.Migrations;

public partial class Bad : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(name: "Users", columns: table => new { });
    }
}
